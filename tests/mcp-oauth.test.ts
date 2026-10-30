import { describe, it, expect } from "vitest";
import {
  isJwtLike,
  jwtExpired,
  loadMcpOAuthConfig,
  protectedResourceMetadata,
  prmPaths,
  wwwAuthenticate,
} from "../mcp-server/src/oauth";

const cfg = loadMcpOAuthConfig(
  { MCP_PUBLIC_URL: "https://wiki-mcp.corp/mcp/", MCP_OAUTH_ISSUER: "https://sso.corp/realms/w/" },
  "/mcp",
)!;
const jwt = (payload: object) => `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;

describe("MCP OAuth 안내", () => {
  it("둘 중 하나라도 없으면 OAuth 모드 꺼짐", () => {
    expect(loadMcpOAuthConfig({ MCP_PUBLIC_URL: "https://x/mcp" }, "/mcp")).toBeNull();
    expect(loadMcpOAuthConfig({ MCP_OAUTH_ISSUER: "https://sso.corp/realms/w" }, "/mcp")).toBeNull();
  });

  it("MCP_PUBLIC_URL이 http(s) URL이 아니면 기동 시 예외", () => {
    const issuer = "https://sso.corp/realms/w";
    expect(() => loadMcpOAuthConfig({ MCP_PUBLIC_URL: "wiki-mcp.corp/mcp", MCP_OAUTH_ISSUER: issuer }, "/mcp")).toThrow(
      /MCP_PUBLIC_URL/,
    );
    expect(() => loadMcpOAuthConfig({ MCP_PUBLIC_URL: "ftp://x/mcp", MCP_OAUTH_ISSUER: issuer }, "/mcp")).toThrow(
      /MCP_PUBLIC_URL/,
    );
  });

  it("PRM 본문", () => {
    expect(protectedResourceMetadata(cfg)).toEqual({
      resource: "https://wiki-mcp.corp/mcp",
      authorization_servers: ["https://sso.corp/realms/w"],
      bearer_methods_supported: ["header"],
    });
  });

  it("PRM 경로 두 개", () => {
    expect(prmPaths(cfg)).toEqual(["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]);
  });

  it("WWW-Authenticate", () => {
    expect(wwwAuthenticate(cfg)).toBe(
      'Bearer resource_metadata="https://wiki-mcp.corp/.well-known/oauth-protected-resource/mcp"',
    );
    expect(wwwAuthenticate(cfg, "invalid_token")).toBe(
      'Bearer resource_metadata="https://wiki-mcp.corp/.well-known/oauth-protected-resource/mcp", error="invalid_token"',
    );
  });

  it("jwtExpired: 30초 여유", () => {
    expect(jwtExpired(jwt({ exp: 1000 }), 960)).toBe(false);
    expect(jwtExpired(jwt({ exp: 1000 }), 970)).toBe(true);
  });

  it("jwtExpired: 깨진 payload·exp 없음은 false (위키가 판정)", () => {
    expect(jwtExpired("eyJhbGciOiJSUzI1NiJ9.!!!.sig", 0)).toBe(false);
    expect(jwtExpired(jwt({ sub: "x" }), 0)).toBe(false);
  });

  it("isJwtLike: PAT는 아님", () => {
    expect(isJwtLike("swk_abc")).toBe(false);
    expect(isJwtLike(jwt({ exp: 1 }))).toBe(true);
  });
});
