import { describe, it, expect } from "vitest";
import { editSource, rateLimitKey } from "@/lib/api-actor";

const base = { userId: "u-1", groups: [], isWikiAdmin: false, tokenId: null, tokenName: null };

describe("editSource", () => {
  it("세션은 web", () => {
    expect(editSource({ ...base, via: "session" })).toEqual({ source: "web", viaLabel: null });
  });
  it("PAT는 api + 토큰 이름", () => {
    expect(editSource({ ...base, via: "token", tokenId: "t1", tokenName: "laptop" })).toEqual({ source: "api", viaLabel: "laptop" });
  });
  it("OAuth는 api + 클라이언트 라벨", () => {
    expect(editSource({ ...base, via: "oauth", tokenName: "Claude Code (MCP)" })).toEqual({ source: "api", viaLabel: "Claude Code (MCP)" });
  });
});

describe("rateLimitKey", () => {
  it("세션은 null, 토큰은 tokenId, OAuth는 oauth:userId", () => {
    expect(rateLimitKey({ ...base, via: "session" })).toBeNull();
    expect(rateLimitKey({ ...base, via: "token", tokenId: "t1" })).toBe("t1");
    expect(rateLimitKey({ ...base, via: "oauth" })).toBe("oauth:u-1");
  });
});
