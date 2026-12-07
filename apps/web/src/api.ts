import { getLang, type Key, translate } from "./i18n";
import type { ActivityEntry, Me, Prefs, SourceRecordView } from "./types";

export class ApiError extends Error {
  status: number;
  reason: string;
  /** The parsed error body, for flows that need more than the reason (for example sensitivity flags). */
  body: Record<string, unknown>;
  constructor(status: number, reason: string, body: Record<string, unknown> = {}) {
    super(reason);
    this.name = "ApiError";
    this.status = status;
    this.reason = reason;
    this.body = body;
  }
}

// The API answers `{error, reason?}`. Errors without a reason get plain wording in the viewer's language.
const ERROR_KEY: Record<string, Key> = {
  not_found: "err.not_found",
  revision_conflict: "err.revision_conflict",
  sensitivity_flags_pending: "err.sensitivity_flags_pending",
  user_validation_required: "err.user_validation_required",
  seed_disabled: "err.seed_disabled",
  audit_unavailable: "err.audit_unavailable",
  rate_limited: "err.rate_limited",
  not_supported: "err.not_supported",
  customer_permission_required: "err.customer_permission_required",
  permission_reference_required: "err.permission_reference_required",
};

function reasonOf(status: number, data: unknown): string {
  if (data && typeof data === "object") {
    const d = data as { reason?: unknown; error?: unknown };
    if (typeof d.reason === "string" && d.reason) return d.reason;
    if (typeof d.error === "string") {
      const k = ERROR_KEY[d.error];
      return k ? translate(getLang(), k) : d.error.replace(/_/g, " ");
    }
  }
  return translate(getLang(), "err.failed", { status });
}

export type Method = "GET" | "POST" | "PUT" | "DELETE";

export interface RequestOptions {
  idempotencyKey?: string;
}

const TRANSIENT_STATUS = new Set([502, 503, 504]);

export async function request<T>(
  method: Method,
  path: string,
  body?: unknown,
  opts?: RequestOptions,
): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (opts?.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;
  const init: RequestInit = {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  };
  let res = await fetch(path, init);
  if (method === "GET" && TRANSIENT_STATUS.has(res.status)) {
    await new Promise((r) => setTimeout(r, 200));
    res = await fetch(path, init);
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const errBody = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
    throw new ApiError(res.status, reasonOf(res.status, data), errBody);
  }
  return data as T;
}

const q = encodeURIComponent;

export const api = {
  me: () => request<Me>("GET", "/v1/me"),
  authProviders: () =>
    request<{ entra: boolean; access: boolean; loginUrl: string }>("GET", "/auth/providers"),
  logout: () => request<{ ok: boolean }>("POST", "/auth/logout", {}),
  source: (id: string) => request<SourceRecordView>("GET", `/v1/sources/${q(id)}`),
  activity: () => request<ActivityEntry[]>("GET", "/v1/activity"),
  prefs: () => request<Prefs>("GET", "/v1/ux/prefs"),
  savePrefs: (p: Partial<Prefs>) => request<Prefs>("PUT", "/v1/ux/prefs", p),
};
