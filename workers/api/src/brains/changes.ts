// Fail-closed Visual Markdown Changelog & SSRF-Safe GitHub Repo .md Change Tracker.
// - GET /v1/brains/changes       Cross-brain chronological Markdown diffs with exact dates (source-ACL filtered)
// - GET /v1/brains/repo-changes  Read-only GitHub repository .md commit & patch viewer (strict owner/repo allowlist, zero SSRF, zero PII)

import { Hono } from "hono";
import { requireOrg, viewOf } from "../auth.ts";
import { humanIdsOf } from "../human.ts";
import { mapBatchedSettled } from "../lib/batch.ts";
import { withFastCache } from "../lib/fast-cache.ts";
import type { AppDeps, AppEnv } from "../types.ts";
import { bad, notFound, sess } from "../ux/util.ts";
import {
  hiddenLinkFilter,
  lineReadable,
  pageVisible,
  RESTRICTED,
  readableMany,
} from "../wiki/routes.ts";
import { citationsOf } from "../wiki/text.ts";
import { admittedBrainParams, type Brain, brainOf } from "./open.ts";
import { roleOfBrain } from "./shared.ts";

const REPO_RE = /^[A-Za-z0-9_.-]{1,64}\/[A-Za-z0-9_.-]{1,100}$/;
const BRANCH_RE = /^[A-Za-z0-9_./-]{1,64}$/;
const DAY_MS = 86_400_000;

export interface DiffLine {
  type: "add" | "del" | "same";
  text: string;
}

/** Parse a unified git patch string into clean DiffLine entries (capped for safe rendering). */
export function parseGitPatch(patch: string, maxLines = 220): DiffLine[] {
  const out: DiffLine[] = [];
  for (const raw of patch.split(/\r?\n/)) {
    if (out.length >= maxLines) break;
    if (raw.startsWith("@@")) {
      out.push({ type: "same", text: raw });
    } else if (raw.startsWith("+") && !raw.startsWith("+++")) {
      out.push({ type: "add", text: raw.slice(1) });
    } else if (raw.startsWith("-") && !raw.startsWith("---")) {
      out.push({ type: "del", text: raw.slice(1) });
    } else if (raw.startsWith(" ")) {
      out.push({ type: "same", text: raw.slice(1) });
    }
  }
  return out;
}

export function changesRoutes(_deps: AppDeps): Hono<AppEnv> {
  const r = new Hono<AppEnv>();

  // ---- 1. Cross-Brain Visual Markdown Changes Feed ----

  r.get("/brains/changes", async (c) => {
    const t0 = Date.now();
    const s = sess(c);
    const view = viewOf(s);
    const org = requireOrg(s);

    const brainFilter = (c.req.query("brain") ?? "all").trim();
    const daysRaw = Number(c.req.query("days") ?? "90");
    const days = Number.isFinite(daysRaw) ? Math.max(1, Math.min(365, Math.trunc(daysRaw))) : 90;
    const limitRaw = Number(c.req.query("limit") ?? "45");
    const limit = Number.isFinite(limitRaw) ? Math.max(5, Math.min(100, Math.trunc(limitRaw))) : 45;
    const q = (c.req.query("q") ?? "").trim().toLowerCase();

    const humanIds = await humanIdsOf(c.env, s);
    const allAdmitted = admittedBrainParams(c);

    let targetParams: { param: string }[] = [];
    if (brainFilter === "all") {
      targetParams = allAdmitted.slice(0, 28);
    } else if (brainFilter === "me") {
      targetParams = [{ param: "me" }];
    } else {
      const node = view.nodes.get(brainFilter);
      if (node?.kind === "department") {
        const set = new Set<string>([brainFilter, ...node.childIds]);
        targetParams = allAdmitted.filter((p) => set.has(p.param));
        if (!targetParams.length) throw notFound();
      } else {
        const match = allAdmitted.find((p) => p.param === brainFilter);
        if (!match) throw notFound();
        targetParams = [match];
      }
    }

    const { data, hit } = await withFastCache(
      c,
      `changes:${brainFilter}:${days}:${limit}:${q}`,
      async () => {
        const opened = (
          await mapBatchedSettled(
            targetParams,
            24,
            (p) => brainOf(c, p.param, humanIds),
            "changes_open",
          )
        ).filter((b): b is Brain => b !== null);
        if (!opened.length && brainFilter !== "all") throw notFound();

        const since = s.ctx.now - days * DAY_MS;
        const perBrain = (
          await mapBatchedSettled(
            opened,
            24,
            async (b) => {
              const bundle = await b.stub.brainChangesBundle(since, 25);
              return {
                b,
                rows: bundle.rows,
                pageById: new Map(bundle.pages.map((p) => [p.id, p])),
              };
            },
            "changes_bundle",
          )
        ).filter((x): x is NonNullable<typeof x> => x !== null);

        // Batch source-ACL verification across all candidate diff lines & current page citations
        const oks = await readableMany(
          c,
          perBrain.map((x) => ({
            w: { view: x.b.view, personal: x.b.personal, stub: x.b.stub },
            ids: [
              ...x.rows.flatMap((row) => row.diff.flatMap((d) => citationsOf(d.text))),
              ...x.rows.flatMap((row) => {
                const p = x.pageById.get(row.pageId);
                return p ? citationsOf(p.markdown) : [];
              }),
            ],
          })),
        );

        interface ChangeItem {
          id: string;
          brainId: string;
          brainName: string;
          departmentName: string;
          pageId: string;
          title: string;
          pageType: string;
          origin: string;
          revision: number;
          prevRevision: number | null;
          change: "new" | "updated";
          at: string;
          actor: string | null;
          added: number;
          removed: number;
          diff: DiffLine[];
        }

        const items: ChangeItem[] = [];

        for (let i = 0; i < perBrain.length; i++) {
          const entry = perBrain[i];
          const ok = oks[i];
          if (!entry || !ok) continue;
          const { b, rows, pageById } = entry;
          const editor = b.can.edit && ["editor", "steward", "owner"].includes(roleOfBrain(b));
          const deptId = b.vn?.dept ?? (b.vn?.kind === "department" ? b.vn.id : null);
          const departmentName =
            b.param === "core"
              ? "Company Global"
              : b.param === "me"
                ? "Personal Brain"
                : b.vn?.kind === "account"
                  ? "Strategic Accounts"
                  : ((deptId ? org.nodes.get(deptId)?.label : null) ?? b.label);

          const unlink = await hiddenLinkFilter(
            c,
            { view: b.view, personal: b.personal, stub: b.stub },
            rows.flatMap((r) => r.diff.map((d) => d.text)),
          );

          for (const row of rows) {
            const curPage = pageById.get(row.pageId);
            if (!curPage || !pageVisible(citationsOf(curPage.markdown), ok)) continue;

            const safeDiff: DiffLine[] = row.diff.flatMap((d) => {
              // Never expose deleted text from a hidden prior revision to non-editors
              if (row.prevHidden && !editor && d.type === "del") return [];
              const masked = lineReadable(d.text, ok) ? d.text : `- ${RESTRICTED}`;
              return [{ type: d.type, text: unlink(masked) }];
            });

            const added = safeDiff.filter((d) => d.type === "add").length;
            const removed = safeDiff.filter((d) => d.type === "del").length;
            if (added === 0 && removed === 0) continue;

            const safeTitle = pageVisible(
              citationsOf(
                safeDiff
                  .filter((d) => d.type !== "del")
                  .map((d) => d.text)
                  .join("\n"),
              ),
              ok,
            )
              ? row.title
              : RESTRICTED;

            if (
              q &&
              !safeTitle.toLowerCase().includes(q) &&
              !b.label.toLowerCase().includes(q) &&
              !departmentName.toLowerCase().includes(q) &&
              !safeDiff.some((d) => d.text.toLowerCase().includes(q))
            ) {
              continue;
            }

            items.push({
              id: `${b.param}:${row.pageId}:r${row.revision}`,
              brainId: b.param,
              brainName: b.label,
              departmentName,
              pageId: row.pageId,
              title: safeTitle,
              pageType: row.type,
              origin: row.origin,
              revision: row.revision,
              prevRevision: row.prevRevision,
              change: row.change,
              at: new Date(row.at).toISOString(),
              actor: row.actor,
              added,
              removed,
              diff: safeDiff,
            });
          }
        }

        // Prioritize updated multi-revision diffs cleanly by date DESC (tie-break: updated before initial seed)
        items.sort(
          (a, z) =>
            z.at.localeCompare(a.at) ||
            Number(z.change === "updated") - Number(a.change === "updated") ||
            z.revision - a.revision,
        );

        const capped = items.slice(0, limit);

        return {
          days,
          total: items.length,
          updatedCount: items.filter((x) => x.change === "updated").length,
          items: capped,
          brains: allAdmitted
            .map((p) => ({
              id: p.param,
              label: p.vn?.label ?? (p.param === "me" ? "Personal Brain" : "Company Global"),
            }))
            .sort((a, z) => a.label.localeCompare(z.label)),
        };
      },
    );

    c.header("Cache-Control", "no-store");
    c.header("Server-Timing", `md_changes;dur=${Date.now() - t0};desc="${hit ? "hit" : "miss"}"`);
    return c.json(data);
  });

  // ---- 2. SSRF-Safe Read-Only GitHub Repository .md Change Tracker ----

  r.get("/brains/repo-changes", async (c) => {
    if (sess(c).internal) {
      return c.json(
        {
          error: "forbidden",
          reason: "Repository change checks require an interactive browser session",
        },
        403,
      );
    }
    const repo = (c.req.query("repo") ?? "mysticalsin/secondary").trim();
    const branch = (c.req.query("branch") ?? "main").trim();
    const rawLimit = Number(c.req.query("limit") ?? "8");
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(12, Math.trunc(rawLimit))) : 8;

    // Strictly validate owner/repo and branch to guarantee zero SSRF or path traversal
    if (!REPO_RE.test(repo)) throw bad("invalid_repo");
    if (!BRANCH_RE.test(branch) || branch.includes("..")) throw bad("invalid_branch");

    const [owner, name] = repo.split("/") as [string, string];
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "Secondary-Enterprise-Brain/1.0",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (c.env.GITHUB_TOKEN?.trim()) {
      headers.Authorization = `Bearer ${c.env.GITHUB_TOKEN.trim()}`;
    }

    const fetchJson = async (
      url: string,
    ): Promise<{ ok: boolean; status: number; data: unknown }> => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8_000);
      try {
        const res = await fetch(url, {
          headers,
          redirect: "error",
          signal: ctrl.signal,
        });
        if (!res.ok) return { ok: false, status: res.status, data: null };
        return { ok: true, status: res.status, data: await res.json() };
      } catch {
        return { ok: false, status: 502, data: null };
      } finally {
        clearTimeout(timer);
      }
    };

    const listUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/commits?sha=${encodeURIComponent(branch)}&per_page=${Math.min(20, limit * 2)}`;
    const listRes = await fetchJson(listUrl);

    c.header("Cache-Control", "no-store");
    if (!listRes.ok || !Array.isArray(listRes.data)) {
      const reason =
        listRes.status === 404
          ? "Repository or branch not found (private repositories require a configured GITHUB_TOKEN)."
          : listRes.status === 403
            ? "GitHub public API rate limit reached. Try again shortly or configure a read-only GITHUB_TOKEN secret."
            : "Could not reach GitHub API right now.";
      return c.json({ ok: false, repo, branch, reason, commits: [] });
    }

    type RawCommitItem = {
      sha?: string;
      html_url?: string;
      commit?: {
        message?: string;
        author?: { name?: string; date?: string };
      };
      author?: { login?: string } | null;
    };

    const rawCommits = (listRes.data as RawCommitItem[])
      .filter((x) => typeof x.sha === "string" && /^[0-9a-f]{7,40}$/i.test(x.sha))
      .slice(0, limit);

    type RawCommitDetail = RawCommitItem & {
      files?: {
        filename?: string;
        status?: string;
        additions?: number;
        deletions?: number;
        patch?: string;
      }[];
    };

    const detailed = await Promise.all(
      rawCommits.map(async (item) => {
        const sha = item.sha as string;
        const det = await fetchJson(
          `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/commits/${encodeURIComponent(sha)}`,
        );
        if (!det.ok || !det.data || typeof det.data !== "object") return null;
        const d = det.data as RawCommitDetail;
        const mdFiles = (d.files ?? [])
          .filter(
            (f) =>
              typeof f.filename === "string" &&
              /\.(md|mdx)$/i.test(f.filename) &&
              !f.filename.includes(".."),
          )
          .slice(0, 12)
          .map((f) => ({
            filename: f.filename as string,
            status: f.status ?? "modified",
            additions: Number(f.additions ?? 0),
            deletions: Number(f.deletions ?? 0),
            diff: typeof f.patch === "string" ? parseGitPatch(f.patch, 220) : [],
          }));
        if (!mdFiles.length) return null;
        const fullMsg = String(d.commit?.message ?? "").trim();
        const title = fullMsg.split(/\r?\n/)[0]?.slice(0, 160) ?? sha.slice(0, 7);
        // Strip email addresses strictly (zero PII): expose only GitHub login or safe display name
        const author =
          d.author?.login ??
          d.commit?.author?.name?.replace(/<[^>]+>/g, "").trim() ??
          "contributor";
        return {
          sha,
          shortSha: sha.slice(0, 7),
          date: d.commit?.author?.date ?? new Date().toISOString(),
          author,
          title,
          url: `https://github.com/${owner}/${name}/commit/${sha}`,
          files: mdFiles,
          totalAdditions: mdFiles.reduce((n, f) => n + f.additions, 0),
          totalDeletions: mdFiles.reduce((n, f) => n + f.deletions, 0),
        };
      }),
    );

    const commits = detailed.filter((x): x is NonNullable<typeof x> => x !== null);
    return c.json({
      ok: true,
      repo,
      branch,
      commits,
    });
  });

  return r;
}
