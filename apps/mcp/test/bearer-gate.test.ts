// Auth-boundary integration tests for the hosted MCP Worker.
//
// Slice 3a tested a prefix-only bearer gate; slice 3b replaces that
// with `workers-oauth-provider` (`SK-MCP-011`/`-012`) + `McpAgent`
// Durable Object sessions (`SK-MCP-014`). The protocol body is still
// exercised in `packages/mcp/`; these tests run inside the Workers
// runtime via `cloudflareTest` so the OAuthProvider's
// `cloudflare:workers` import resolves and `SELF.fetch` hits the
// same handler wrangler will run in prod.
//
// Coverage:
//   • OAuth metadata served on `/.well-known/oauth-authorization-server`.
//   • `/mcp` without a valid OAuth access token returns 401 — no raw
//     `sk_*` bypass per the new architecture.
//   • The bridge-callback path rejects malformed input before
//     touching the upstream API.
//   • `/health` stays unauthenticated (route-monitor parity).
//   • An OAuth-authenticated `initialize` + `tools/list` through `McpAgent`.

import { env, SELF } from "cloudflare:test";
import { getOAuthApi } from "@cloudflare/workers-oauth-provider";
import { describe, expect, it } from "vitest";

describe("apps/mcp auth boundary (slice 3b)", () => {
  it("serves OAuth authorization-server metadata", async () => {
    const res = await SELF.fetch("https://mcp.nlqdb.test/.well-known/oauth-authorization-server");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(typeof body["authorization_endpoint"]).toBe("string");
    expect(typeof body["token_endpoint"]).toBe("string");
    // SK-MCP-012 — single `mcp` scope.
    expect(body["scopes_supported"]).toEqual(["mcp"]);
    // SK-MCP-011 — DCR endpoint advertised.
    expect(typeof body["registration_endpoint"]).toBe("string");
  });

  it("rejects /mcp without an Authorization header (OAuth gate)", async () => {
    const res = await SELF.fetch("https://mcp.nlqdb.test/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "ping", id: 1 }),
    });
    expect(res.status).toBe(401);
  });

  it("rejects /mcp with a raw sk_mcp bearer (no OAuth grant)", async () => {
    // Slice 3a accepted raw `sk_mcp_*` here; 3b's OAuthProvider only
    // accepts its own access tokens issued via `/authorize` -> `/token`.
    const res = await SELF.fetch("https://mcp.nlqdb.test/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer sk_mcp_test_dev_abcdef0123456789",
      },
      body: JSON.stringify({ jsonrpc: "2.0", method: "ping", id: 1 }),
    });
    expect(res.status).toBe(401);
  });

  it("rejects /mcp with a bogus OAuth access token", async () => {
    const res = await SELF.fetch("https://mcp.nlqdb.test/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer not_a_real_access_token",
      },
      body: JSON.stringify({ jsonrpc: "2.0", method: "ping", id: 1 }),
    });
    expect(res.status).toBe(401);
  });

  it("/oauth/mcp-bridge-callback without code+flow returns 400", async () => {
    const res = await SELF.fetch("https://mcp.nlqdb.test/oauth/mcp-bridge-callback");
    expect(res.status).toBe(400);
  });

  it("/oauth/mcp-bridge-callback with malformed flow returns 400", async () => {
    const res = await SELF.fetch(
      "https://mcp.nlqdb.test/oauth/mcp-bridge-callback?code=abc123&flow=not-base64url!!!",
    );
    expect(res.status).toBe(400);
  });

  // `/authorize` is handled by our `bridgeHandler.handleAuthorize`
  // (OAuthProvider delegates it to `defaultHandler`). A real Cursor
  // install sends a custom-scheme `redirect_uri` (`cursor://…`), an
  // RFC 8707 `resource` indicator, and S256 PKCE — exactly the request
  // that 1101'd in prod on 2026-06-25. With BETTER_AUTH_SECRET present
  // it must reach the consent screen (302), never throw / never 500.
  it("/authorize with Cursor's custom-scheme redirect_uri + resource + PKCE reaches consent (302)", async () => {
    const reg = await SELF.fetch("https://mcp.nlqdb.test/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Cursor",
        redirect_uris: ["cursor://anysphere.cursor-mcp/oauth/callback"],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        scope: "mcp",
      }),
    });
    expect(reg.status).toBe(201);
    const clientId = ((await reg.json()) as Record<string, string>)["client_id"];
    expect(clientId).toBeTruthy();

    const params = new URLSearchParams({
      response_type: "code",
      client_id: clientId as string,
      code_challenge: "80W-cXbDJYh-GOZquemS6aBLf0WcSB5S5RJ1P33YrqU",
      code_challenge_method: "S256",
      redirect_uri: "cursor://anysphere.cursor-mcp/oauth/callback",
      state: "abc123state",
      scope: "mcp",
      resource: "https://mcp.nlqdb.com/mcp",
    });
    const res = await SELF.fetch(`https://mcp.nlqdb.test/authorize?${params.toString()}`, {
      redirect: "manual",
    });
    // The regression guard: must NOT be a 1101/500 (worker exception).
    expect(res.status).not.toBe(500);
    expect(res.status).toBe(302);
    // Redirects to the consent screen with the signed flow blob.
    const loc = res.headers.get("location");
    expect(loc).toBeTruthy();
    expect(new URL(loc as string).pathname).toBe("/oauth/mcp-authorize");
    const flow = new URL(loc as string).searchParams.get("flow") as string;
    expect(flow).toBeTruthy();
    // The signed blob carries the RFC 9207 issuer + RFC 8707 resource so
    // the bridge callback rebuilds the same AuthRequest parseAuthRequest saw.
    const payload = JSON.parse(
      atob((flow.split(".")[0] as string).replace(/-/g, "+").replace(/_/g, "/")),
    ) as Record<string, unknown>;
    expect(payload["is"]).toBe("https://mcp.nlqdb.test");
    expect(payload["rs"]).toBe("https://mcp.nlqdb.com/mcp");
  });

  it("/authorize without PKCE fails back to the client with error + state + iss", async () => {
    const reg = await SELF.fetch("https://mcp.nlqdb.test/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "NoPkce",
        redirect_uris: ["http://localhost:4567/callback"],
        token_endpoint_auth_method: "none",
      }),
    });
    expect(reg.status).toBe(201);
    const clientId = ((await reg.json()) as Record<string, string>)["client_id"] as string;
    const params = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: "http://localhost:4567/callback",
      state: "s1",
    });
    const res = await SELF.fetch(`https://mcp.nlqdb.test/authorize?${params.toString()}`, {
      redirect: "manual",
    });
    expect(res.status).toBe(302);
    const target = new URL(res.headers.get("location") as string);
    expect(target.origin).toBe("http://localhost:4567");
    expect(target.searchParams.get("error")).toBe("invalid_request");
    expect(target.searchParams.get("state")).toBe("s1");
    expect(target.searchParams.get("iss")).toBe("https://mcp.nlqdb.test");
  });

  it("/authorize with an unknown client renders 400 locally, never redirects", async () => {
    const params = new URLSearchParams({
      response_type: "code",
      client_id: "nope",
      redirect_uri: "https://evil.example/cb",
    });
    const res = await SELF.fetch(`https://mcp.nlqdb.test/authorize?${params.toString()}`, {
      redirect: "manual",
    });
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
  });

  it("advertises the mcp scope in RFC 9728 metadata and a bare 401 challenge", async () => {
    const prm = await SELF.fetch("https://mcp.nlqdb.test/.well-known/oauth-protected-resource/mcp");
    expect(prm.status).toBe(200);
    expect(((await prm.json()) as Record<string, unknown>)["scopes_supported"]).toEqual(["mcp"]);
    const res = await SELF.fetch("https://mcp.nlqdb.test/mcp", { method: "POST" });
    expect(res.status).toBe(401);
    const challenge = res.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain('scope="mcp"');
    // RFC 6750 §3.1 — no error code when the request carried no credentials.
    expect(challenge).not.toContain("error=");
  });

  it("/health stays unauthenticated", async () => {
    const res = await SELF.fetch("https://mcp.nlqdb.test/health");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });

  it("serves the Glama connector-claim file on /.well-known/glama.json", async () => {
    const res = await SELF.fetch("https://mcp.nlqdb.test/.well-known/glama.json");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { maintainers: Array<{ email: string }> };
    expect(body.maintainers[0]?.email).toContain("@");
  });
});

// `SK-MCP-016` — `/mcp` accepts any browser Origin (CORS reflects it,
// cookies never accepted); OAuth / consent endpoints keep the allowlist.
describe("apps/mcp Origin validation", () => {
  it("allows requests with no Origin (native MCP clients, server-to-server)", async () => {
    const res = await SELF.fetch("https://mcp.nlqdb.test/health");
    expect(res.status).toBe(200);
  });

  it("allows the server's own origin on OAuth / discovery routes", async () => {
    const res = await SELF.fetch("https://mcp.nlqdb.test/health", {
      headers: { origin: "https://mcp.nlqdb.test" },
    });
    expect(res.status).toBe(200);
  });

  it("allows the configured web origin (consent screen)", async () => {
    // miniflare binds NLQDB_WEB_ORIGIN=https://app.nlqdb.test.
    const res = await SELF.fetch("https://mcp.nlqdb.test/health", {
      headers: { origin: "https://app.nlqdb.test" },
    });
    expect(res.status).toBe(200);
  });

  it("rejects an unknown browser origin on discovery / OAuth routes with 403", async () => {
    const res = await SELF.fetch("https://mcp.nlqdb.test/.well-known/oauth-authorization-server", {
      headers: { origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
  });
});

// `SK-MCP-016` — `/mcp` transport accepts any browser Origin so
// browser-based MCP clients (llama.cpp web UI, in-browser agent hosts)
// can connect. The load-bearing invariant is that `/mcp` reads only
// Bearer tokens and NEVER cookies (which closes the CSRF path a wide
// CORS surface would otherwise open).
describe("apps/mcp /mcp browser-origin support (SK-MCP-016)", () => {
  it("answers OPTIONS preflight from an arbitrary browser Origin with CORS", async () => {
    const res = await SELF.fetch("https://mcp.nlqdb.test/mcp", {
      method: "OPTIONS",
      headers: {
        origin: "http://127.0.0.1:8080",
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization, content-type",
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:8080");
    expect(res.headers.get("access-control-allow-headers")).toContain("authorization");
    // DELETE must be advertised so a browser client can preflight session teardown.
    expect(res.headers.get("access-control-allow-methods") ?? "").toContain("DELETE");
    expect(res.headers.get("access-control-expose-headers") ?? "").toContain("Mcp-Session-Id");
    // No credentials — cookies are never accepted on /mcp.
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
  });

  it("returns 401 with CORS headers on an arbitrary browser Origin so the browser can read WWW-Authenticate", async () => {
    // A browser client must be able to READ the 401 + WWW-Authenticate
    // to start the OAuth flow — without CORS on the error the flow
    // dead-ends in the browser.
    const res = await SELF.fetch("https://mcp.nlqdb.test/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://127.0.0.1:8080",
      },
      body: JSON.stringify({ jsonrpc: "2.0", method: "ping", id: 1 }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:8080");
    expect(res.headers.get("access-control-expose-headers") ?? "").toContain("WWW-Authenticate");
  });

  it("does not authenticate /mcp via cookies (the invariant that keeps wide CORS safe)", async () => {
    // If /mcp ever accepted cookie-based auth, the wide CORS surface
    // above would open a CSRF path. This test pins the invariant: a
    // request carrying only cookies (no Authorization header) is
    // unauthenticated.
    const res = await SELF.fetch("https://mcp.nlqdb.test/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://127.0.0.1:8080",
        cookie: "session=whatever; better-auth.session_token=whatever",
      },
      body: JSON.stringify({ jsonrpc: "2.0", method: "ping", id: 1 }),
    });
    expect(res.status).toBe(401);
  });
});

// The authenticated `/mcp` path end to end: an OAuth grant minted in-runtime,
// redeemed at `/token`, then `initialize` + `tools/list` served by the
// `McpAgent` Durable Object — the only test that runs `agents/mcp` itself.
describe("apps/mcp authenticated session (McpAgent)", () => {
  const MCP = "https://mcp.nlqdb.test";
  const REDIRECT = "https://client.test/cb";

  async function mintAccessToken(): Promise<string> {
    const helpers = getOAuthApi(
      {
        apiRoute: "/mcp",
        apiHandler: { fetch: () => new Response(null) } as never,
        defaultHandler: { fetch: () => new Response(null) } as never,
        authorizeEndpoint: "/authorize",
        tokenEndpoint: "/token",
        clientRegistrationEndpoint: "/register",
      },
      env as never,
    );
    const client = await helpers.createClient({
      redirectUris: [REDIRECT],
      tokenEndpointAuthMethod: "none",
    });
    const verifier = "v".repeat(64);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const { redirectTo } = await helpers.completeAuthorization({
      request: {
        responseType: "code",
        clientId: client.clientId,
        redirectUri: REDIRECT,
        scope: ["mcp"],
        state: "s",
        codeChallenge: challenge,
        codeChallengeMethod: "S256",
      },
      userId: "u_test",
      metadata: {},
      scope: ["mcp"],
      props: {
        bearer: "sk_mcp_test_dev_abcdef0123456789",
        bearerHash: "hash",
        userId: "u_test",
        mcpHost: "test",
        deviceId: "d_test",
      },
    });
    const res = await SELF.fetch(`${MCP}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: new URL(redirectTo).searchParams.get("code") ?? "",
        redirect_uri: REDIRECT,
        client_id: client.clientId,
        code_verifier: verifier,
      }),
    });
    expect(res.status).toBe(200);
    return ((await res.json()) as { access_token: string }).access_token;
  }

  // Streamable HTTP answers as JSON or as an SSE frame; take the last `data:`.
  async function rpcResult<T>(res: Response): Promise<T> {
    const text = (await res.text()).trim();
    const json = text.startsWith("{")
      ? text
      : (text
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .at(-1)
          ?.slice(5) ?? "null");
    return (JSON.parse(json) as { result: T }).result;
  }

  it("serves initialize (revision 2025-11-25, SK-MCP-015) and the full tool catalog", async () => {
    const headers = {
      authorization: `Bearer ${await mintAccessToken()}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    const init = await SELF.fetch(`${MCP}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "bearer-gate-test", version: "0.0.0" },
        },
      }),
    });
    expect(init.status).toBe(200);
    const session = { ...headers, "mcp-session-id": init.headers.get("mcp-session-id") ?? "" };
    expect((await rpcResult<{ protocolVersion: string }>(init)).protocolVersion).toBe("2025-11-25");

    await SELF.fetch(`${MCP}/mcp`, {
      method: "POST",
      headers: session,
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    const list = await SELF.fetch(`${MCP}/mcp`, {
      method: "POST",
      headers: session,
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(list.status).toBe(200);
    const { tools } = await rpcResult<{ tools: { name: string }[] }>(list);
    expect(tools.map((t) => t.name)).toEqual(
      expect.arrayContaining(["nlqdb_query", "nlqdb_list_proposals", "nlqdb_apply_proposal"]),
    );
  });
});
