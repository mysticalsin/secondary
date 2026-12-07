// AES-GCM-256 credential encryption for external MCP server secrets.
// Secrets are encrypted before touching Durable Object SQLite and never returned by any API.

import type { McpSecretPayload } from "./types.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

const toB64 = (buf: Uint8Array): string => {
  let bin = "";
  for (const b of buf) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const fromB64 = (s: string): Uint8Array => {
  const pad = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

/** Resolve key material: dedicated MCP_CRED_KEY first, then INTERNAL_HMAC_KEY in dev/test only. */
export function credKeyMaterial(env: Env): string | null {
  const dedicated = (env.MCP_CRED_KEY ?? "").trim();
  if (dedicated.length >= 16) return dedicated;
  if (env.ENVIRONMENT === "dev") {
    const fallback = (env.INTERNAL_HMAC_KEY ?? env.BRIEF_PROOF_KEY ?? "").trim();
    if (fallback.length >= 16) return `mcp-cred-dev:${fallback}`;
  }
  return null;
}

async function deriveAesKey(material: string, tenantId: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    enc.encode(`${material}|${tenantId}|mcp-v1`),
  );
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

/** Encrypt a secret payload into an authenticated AES-GCM envelope `v1:<iv>:<ciphertext>`. */
export async function encryptSecret(
  env: Env,
  tenantId: string,
  payload: McpSecretPayload,
): Promise<string | null> {
  const mat = credKeyMaterial(env);
  if (!mat) return null;
  const key = await deriveAesKey(mat, tenantId);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = enc.encode(JSON.stringify(payload));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));
  return `v1:${toB64(iv)}:${toB64(ct)}`;
}

/** Decrypt a stored envelope back into the secret payload. Returns null on tampering or wrong key. */
export async function decryptSecret(
  env: Env,
  tenantId: string,
  envelope: string | null,
): Promise<McpSecretPayload | null> {
  if (!envelope) return null;
  const mat = credKeyMaterial(env);
  if (!mat) return null;
  const parts = envelope.split(":");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  try {
    const key = await deriveAesKey(mat, tenantId);
    const iv = fromB64(parts[1] as string);
    const ct = fromB64(parts[2] as string);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv as BufferSource },
      key,
      ct as BufferSource,
    );
    const parsed = JSON.parse(dec.decode(plain)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as McpSecretPayload)
      : null;
  } catch {
    return null;
  }
}

/** Non-sensitive masked hint for UI display (never reveals the secret). */
export function secretHintOf(payload: McpSecretPayload): string {
  const raw = payload.token ?? payload.apiKey ?? payload.clientSecret ?? "";
  if (raw.length >= 10) return `••••${raw.slice(-4)}`;
  if (payload.headers && Object.keys(payload.headers).length > 0) {
    return `${Object.keys(payload.headers).length} header(s)`;
  }
  return "••••";
}
