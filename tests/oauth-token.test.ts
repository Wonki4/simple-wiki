import { afterEach, beforeAll, beforeEach, describe, it, expect, vi } from "vitest";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWK, type JWTVerifyGetKey } from "jose";
import { isJwtLike, loadOAuthConfig, oauthLabel, verifyOAuthToken } from "@/lib/oauth-token";

const ISS = "http://kc.test/realms/simple-wiki";
const cfg = { issuer: ISS, audience: "simple-wiki-api", allowedAzp: ["simple-wiki-mcp"], labels: {} };

type Key = Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];

let privateKey: Key;
let otherPrivateKey: Key;
let keys: JWTVerifyGetKey;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  const other = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  otherPrivateKey = other.privateKey;
  const jwk: JWK = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  keys = createLocalJWKSet({ keys: [jwk] });
});

const now = () => Math.floor(Date.now() / 1000);

// 거부 시 console.warn 이 나오므로 출력 오염을 막고 로그 내용을 검증할 수 있게 가로챈다.
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
});

// 기본 claims에 덮어쓰기. 값이 undefined인 키는 제거된다.
async function sign(claims: Record<string, unknown>, opts: { key?: Key } = {}) {
  const payload: Record<string, unknown> = {
    iss: ISS,
    aud: "simple-wiki-api",
    azp: "simple-wiki-mcp",
    sub: "u-1",
    email: "alice@example.com",
    name: "Alice",
    preferred_username: "alice",
    exp: now() + 300,
    ...claims,
  };
  for (const k of Object.keys(payload)) if (payload[k] === undefined) delete payload[k];
  return new SignJWT(payload as never).setProtectedHeader({ alg: "RS256", kid: "k1" }).sign(opts.key ?? privateKey);
}

describe("verifyOAuthToken", () => {
  it("정상 토큰 → claims", async () => {
    expect(await verifyOAuthToken(await sign({}), cfg, keys)).toEqual({
      sub: "u-1", azp: "simple-wiki-mcp", email: "alice@example.com", name: "Alice", preferredUsername: "alice",
    });
  });

  it("aud 배열에 다른 값과 함께 있으면 통과", async () => {
    expect(await verifyOAuthToken(await sign({ aud: ["simple-wiki-api", "account"] }), cfg, keys)).not.toBeNull();
  });

  it("aud에 위키가 없으면(웹 로그인 client 토큰) null", async () => {
    expect(await verifyOAuthToken(await sign({ aud: "account", azp: "simple-wiki-app" }), cfg, keys)).toBeNull();
  });

  // azp는 허용된 값 → aud 검사만이 거부 사유가 되도록 분리
  it("azp가 허용이어도 aud가 다르면 null", async () => {
    expect(await verifyOAuthToken(await sign({ aud: "account" }), cfg, keys)).toBeNull();
  });

  it("aud claim이 없으면 null", async () => {
    expect(await verifyOAuthToken(await sign({ aud: undefined }), cfg, keys)).toBeNull();
  });

  it("iss 불일치 → null", async () => {
    expect(await verifyOAuthToken(await sign({ iss: "http://evil/realms/x" }), cfg, keys)).toBeNull();
  });

  it("azp 미허용 → null", async () => {
    expect(await verifyOAuthToken(await sign({ azp: "other-app" }), cfg, keys)).toBeNull();
  });

  it("만료 → null", async () => {
    expect(await verifyOAuthToken(await sign({ exp: now() - 10 }), cfg, keys)).toBeNull();
  });

  it("exp 없음 → null (영구 토큰 거부)", async () => {
    expect(await verifyOAuthToken(await sign({ exp: undefined }), cfg, keys)).toBeNull();
  });

  it("다른 키로 서명 → null", async () => {
    expect(await verifyOAuthToken(await sign({}, { key: otherPrivateKey }), cfg, keys)).toBeNull();
  });

  it("sub 없음 → null", async () => {
    expect(await verifyOAuthToken(await sign({ sub: undefined }), cfg, keys)).toBeNull();
  });

  it("거부 로그에 토큰 본문이 없다", async () => {
    const token = await sign({ azp: "other-app" });
    await verifyOAuthToken(token, cfg, keys);
    await verifyOAuthToken(token.slice(0, -4) + "AAAA", cfg, keys);
    expect(warn).toHaveBeenCalledTimes(2);
    const logged = warn.mock.calls.flat().join("\n");
    expect(logged).toContain("[api-auth] oauth 거부:");
    for (const part of token.split(".")) expect(logged).not.toContain(part);
    expect(logged).not.toContain("alice");
  });

  it("keys 함수가 throw하면 null", async () => {
    const boom = async () => { throw new Error("jwks unreachable"); };
    expect(await verifyOAuthToken(await sign({}), cfg, boom as never)).toBeNull();
  });
});

describe("isJwtLike", () => {
  it("base64url 3세그먼트만 true", () => {
    expect(isJwtLike("eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ4In0.c2ln")).toBe(true);
    expect(isJwtLike("swk_abc")).toBe(false);
    expect(isJwtLike("a.b")).toBe(false);
  });
});

describe("loadOAuthConfig", () => {
  it("허용 azp가 비면 null (fail closed)", () => {
    expect(loadOAuthConfig({ WIKI_OAUTH_AUDIENCE: "simple-wiki-api", AUTH_KEYCLOAK_ISSUER: ISS, WIKI_OAUTH_ALLOWED_AZP: " , " })).toBeNull();
  });

  it("issuer 기본값·라벨 파싱", () => {
    expect(loadOAuthConfig({
      WIKI_OAUTH_AUDIENCE: "simple-wiki-api", AUTH_KEYCLOAK_ISSUER: ISS + "/",
      WIKI_OAUTH_ALLOWED_AZP: "simple-wiki-mcp, cli", WIKI_OAUTH_CLIENT_LABELS: "cli=사내 CLI",
    })).toEqual({ issuer: ISS, audience: "simple-wiki-api", allowedAzp: ["simple-wiki-mcp", "cli"], labels: { cli: "사내 CLI" } });
  });
});

describe("oauthLabel", () => {
  it("기본값", () => {
    expect(oauthLabel(cfg, "simple-wiki-mcp")).toBe("Claude Code (MCP)");
  });
});
