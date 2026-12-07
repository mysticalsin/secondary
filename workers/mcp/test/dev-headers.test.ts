import { describe, expect, it } from "vitest";
import {
  authorizeUrl,
  clearAudit,
  devHeaders,
  envWith,
  getToken,
  pkce,
  register,
  send,
} from "./helpers.ts";

// C1 (security review): a deployed dev worker is public. Dev test headers are an identity only on a
// loopback host. Anywhere else an unconfigured Access means 401, never a header-chosen identity.

const PUBLIC_HOST = "https://secondary-mcp-dev.example.workers.dev";

async function authorizeAt(base: string, headers: Record<string, string>) {
  const e = envWith({ MCP_PUBLIC_URL: base });
  const { body } = await register(e, undefined, base);
  const { challenge } = await pkce();
  return send(
    new Request(
      authorizeUrl({
        clientId: body.client_id as string,
        scope: "secondary.read",
        challenge,
        base,
      }),
      { headers },
    ),
    e,
  );
}

describe("dev test headers (C1)", () => {
  it("are refused on a non-loopback host: 401 at /authorize", async () => {
    const res = await authorizeAt(PUBLIC_HOST, devHeaders({ email: "x@y.z", persona: "ceo" }));
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain('name="handle"');
  });

  it("are refused on a non-loopback host for the consent POST too", async () => {
    const res = await send(
      new Request(`${PUBLIC_HOST}/authorize`, {
        method: "POST",
        headers: { ...devHeaders({}), "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ handle: "h", decision: "approve" }),
      }),
      envWith({ MCP_PUBLIC_URL: PUBLIC_HOST }),
    );
    expect(res.status).toBe(401);
  });

  it("do not let an anonymous caller on a public host get a token", async () => {
    await clearAudit();
    await expect(
      getToken({ base: PUBLIC_HOST, e: envWith({ MCP_PUBLIC_URL: PUBLIC_HOST }) }),
    ).rejects.toThrow(/authorize failed 401/);
  });

  it("still work on localhost and 127.0.0.1", async () => {
    expect((await authorizeAt("http://localhost", devHeaders({}))).status).toBe(200);
    expect((await authorizeAt("http://127.0.0.1", devHeaders({}))).status).toBe(200);
  });
});

describe("ALLOWED_EMAILS gate on MCP", () => {
  it("blocks unlisted emails at /authorize and revokes access on /mcp even with an existing token", async () => {
    const allowed = "invited.mcp@example.invalid";
    const blocked = "stranger.mcp@example.invalid";
    const restrictedEnv = envWith({ ALLOWED_EMAILS: allowed });

    // 1. Unlisted email cannot authorize (401)
    const { body: client } = await register(restrictedEnv, undefined, "http://localhost");
    const { challenge } = await pkce();
    const deniedAuth = await send(
      new Request(
        authorizeUrl({
          clientId: client.client_id as string,
          scope: "secondary.read",
          challenge,
          base: "http://localhost",
        }),
        { headers: devHeaders({ email: blocked }) },
      ),
      restrictedEnv,
    );
    expect(deniedAuth.status).toBe(401);

    // 2. Listed email authorizes and obtains a token
    const issued = await getToken({
      base: "http://localhost",
      email: allowed,
      e: restrictedEnv,
    });
    expect(issued.token).toBeTruthy();

    // 3. If the email is later removed from ALLOWED_EMAILS, even that existing OAuth token is blocked (403) at /mcp
    const tightenedEnv = envWith({ ALLOWED_EMAILS: "different.user@example.invalid" });
    const mcpRes = await send(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${issued.token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      tightenedEnv,
    );
    expect(mcpRes.status).toBe(403);
  });
});
