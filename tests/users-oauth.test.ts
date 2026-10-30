import { beforeEach, describe, it, expect, vi } from "vitest";
import { Prisma } from "@prisma/client";

const db = vi.hoisted(() => ({
  findUnique: vi.fn(),
  create: vi.fn(),
  updateMany: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ prisma: { user: db } }));

import { ensureOAuthUser } from "@/lib/users";

const select = { id: true, isWikiAdmin: true };
const p2002 = () => new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "test" });

beforeEach(() => {
  db.findUnique.mockReset();
  db.create.mockReset();
  db.updateMany.mockReset();
});

describe("ensureOAuthUser", () => {
  it("기존 사용자는 행 그대로 반환하고 갱신하지 않는다(관리자 스냅샷 유지)", async () => {
    db.findUnique.mockResolvedValue({ id: "sub-1", isWikiAdmin: true });
    const claims = { sub: "sub-1", azp: "c", email: "new@x.com", name: "New", preferredUsername: "new" };
    await expect(ensureOAuthUser(claims)).resolves.toEqual({ id: "sub-1", isWikiAdmin: true });
    expect(db.findUnique).toHaveBeenCalledWith({ where: { id: "sub-1" }, select });
    expect(db.create).not.toHaveBeenCalled();
    expect(db.updateMany).not.toHaveBeenCalled();
  });

  it("신규 사용자: username 선점 해제 후 isWikiAdmin=false로 생성", async () => {
    db.findUnique.mockResolvedValue(null);
    db.updateMany.mockResolvedValue({ count: 1 });
    db.create.mockResolvedValue({ id: "sub-1", isWikiAdmin: false });
    const claims = { sub: "sub-1", azp: "c", email: "a@x.com", name: "Alice", preferredUsername: "alice" };
    await expect(ensureOAuthUser(claims)).resolves.toEqual({ id: "sub-1", isWikiAdmin: false });
    expect(db.updateMany).toHaveBeenCalledWith({
      where: { username: "alice", NOT: { id: "sub-1" } },
      data: { username: null },
    });
    expect(db.create).toHaveBeenCalledWith({
      data: { id: "sub-1", email: "a@x.com", name: "Alice", username: "alice", isWikiAdmin: false },
      select,
    });
    expect(db.updateMany.mock.invocationCallOrder[0]).toBeLessThan(db.create.mock.invocationCallOrder[0]);
  });

  it("신규 사용자: email·name 없으면 \"\" / preferredUsername로 대체", async () => {
    db.findUnique.mockResolvedValue(null);
    db.create.mockResolvedValue({ id: "sub-1", isWikiAdmin: false });
    await ensureOAuthUser({ sub: "sub-1", azp: "c", preferredUsername: "alice" });
    expect(db.create).toHaveBeenCalledWith({
      data: { id: "sub-1", email: "", name: "alice", username: "alice", isWikiAdmin: false },
      select,
    });
  });

  it("신규 사용자: preferredUsername도 없으면 선점 해제 없이 username null", async () => {
    db.findUnique.mockResolvedValue(null);
    db.create.mockResolvedValue({ id: "sub-1", isWikiAdmin: false });
    await ensureOAuthUser({ sub: "sub-1", azp: "c" });
    expect(db.updateMany).not.toHaveBeenCalled();
    expect(db.create).toHaveBeenCalledWith({
      data: { id: "sub-1", email: "", name: "", username: null, isWikiAdmin: false },
      select,
    });
  });

  it("create가 P2002면(병렬 첫 요청 경합) 재조회한 행을 반환", async () => {
    db.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "sub-1", isWikiAdmin: false });
    db.create.mockRejectedValue(p2002());
    await expect(ensureOAuthUser({ sub: "sub-1", azp: "c" })).resolves.toEqual({ id: "sub-1", isWikiAdmin: false });
    expect(db.findUnique).toHaveBeenCalledTimes(2);
    expect(db.findUnique).toHaveBeenLastCalledWith({ where: { id: "sub-1" }, select });
  });

  it("P2002인데 재조회도 null이면(username 경합 등) 에러를 다시 던진다", async () => {
    const err = p2002();
    db.findUnique.mockResolvedValue(null);
    db.create.mockRejectedValue(err);
    await expect(ensureOAuthUser({ sub: "sub-1", azp: "c" })).rejects.toBe(err);
  });

  it("P2002가 아닌 create 에러는 재조회 없이 다시 던진다", async () => {
    const err = new Error("connection lost");
    db.findUnique.mockResolvedValue(null);
    db.create.mockRejectedValue(err);
    await expect(ensureOAuthUser({ sub: "sub-1", azp: "c" })).rejects.toBe(err);
    expect(db.findUnique).toHaveBeenCalledTimes(1);
  });
});
