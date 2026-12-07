// Changes & Visual Markdown Diffs Hub (/changes).
// Tab 1: Cross-Department Brain Markdown History (source-ACL filtered revisions with dates & inline diffs).
// Tab 2: Live GitHub Repository .md Change Tracker (SSRF-safe read-only commit & .md patch viewer).
import {
  Calendar,
  ExternalLink,
  FileDiff,
  GitCommitHorizontal,
  RefreshCw,
  Search,
  ShieldCheck,
} from "lucide-react";
import { type FormEvent, useState } from "react";
import { Link } from "react-router-dom";
import { Await, Empty } from "../../components/ui";
import { VisualMarkdownDiff } from "../../components/VisualMarkdownDiff";
import { useI18n } from "../../i18n";
import { pageLink } from "../../lib/links";
import { ago } from "../../lib/time";
import { useApp } from "../../state";
import { useApi } from "../../useApi";
import { changesApi } from "../mcp/api";

function fmtDateTime(iso: string, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 16);
  }
}

export function ChangesPage() {
  const { locale } = useI18n();
  const { epoch } = useApp();
  const [tab, setTab] = useState<"brains" | "repo">("brains");

  // Brain Markdown History filters
  const [brain, setBrain] = useState("all");
  const [days, setDays] = useState(90);
  const [search, setSearch] = useState("");
  const [onlyUpdates, setOnlyUpdates] = useState(true);

  const brainChanges = useApi(
    () => changesApi.brains({ brain, days, q: search, limit: 50 }),
    [brain, days, search],
    { swrKey: `${epoch}:changes:${brain}:${days}:${search}` },
  );

  // GitHub Repo .md Tracker state
  const [repoInput, setRepoInput] = useState("mysticalsin/secondary");
  const [branchInput, setBranchInput] = useState("main");
  const [activeRepo, setActiveRepo] = useState({ repo: "mysticalsin/secondary", branch: "main" });

  const repoChanges = useApi(
    () =>
      tab === "repo"
        ? changesApi.repo(activeRepo.repo, activeRepo.branch, 10)
        : Promise.resolve({
            ok: true,
            repo: activeRepo.repo,
            branch: activeRepo.branch,
            commits: [],
          }),
    [tab, activeRepo.repo, activeRepo.branch],
  );

  const onCheckRepo = (e: FormEvent) => {
    e.preventDefault();
    const cleanRepo = repoInput.trim();
    const cleanBranch = branchInput.trim() || "main";
    if (!cleanRepo) return;
    setActiveRepo({ repo: cleanRepo, branch: cleanBranch });
  };

  return (
    <div className="page v4page sc-page" data-testid="changes-page">
      <header className="sc-hero">
        <div className="sc-hero-copy">
          <span className="kg-eyebrow">
            <FileDiff size={13} aria-hidden /> Visual Markdown Change History &amp; Repo Tracker
          </span>
          <h1 className="ptitle">Changes &amp; Markdown Diffs</h1>
          <p className="muted">
            Visually inspect every Markdown update with exact dates, side-by-side or unified diffs,
            and live GitHub repository .md commit history.
          </p>
        </div>
        <div className="sc-hero-actions">
          <Link to="/brains" className="btn soft sm">
            Department Showcase
          </Link>
          <Link to="/graph" className="btn soft sm">
            Knowledge Graph
          </Link>
        </div>
      </header>

      <div className="sc-controls">
        <div className="kg-seg" role="tablist" aria-label="Change source">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "brains"}
            className={`kg-seg-btn${tab === "brains" ? " active" : ""}`}
            onClick={() => setTab("brains")}
            data-testid="changes-tab-brains"
          >
            <FileDiff size={13} aria-hidden /> Brain .md History
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "repo"}
            className={`kg-seg-btn${tab === "repo" ? " active" : ""}`}
            onClick={() => setTab("repo")}
            data-testid="changes-tab-repo"
          >
            <GitCommitHorizontal size={13} aria-hidden /> GitHub Repo .md Commits
          </button>
        </div>

        <span className="muted small kg-acl-note">
          <ShieldCheck size={13} aria-hidden /> Source-ACL redacted · Hidden versions protected
        </span>
      </div>

      {/* TAB 1: CROSS-BRAIN MARKDOWN HISTORY */}
      {tab === "brains" ? (
        <div className="stack">
          <div className="chg-filters">
            <div className="sfield">
              <Search size={14} aria-hidden />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search changed pages, departments, or diff text..."
                aria-label="Search Markdown changes"
              />
            </div>

            <select
              className="select"
              aria-label="Filter by brain"
              value={brain}
              onChange={(e) => setBrain(e.target.value)}
            >
              <option value="all">All Admitted Brains</option>
              {(brainChanges.data?.brains ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>

            <select
              className="select"
              aria-label="Time window"
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
            >
              <option value={7}>Last 7 days</option>
              <option value={30}>Last 30 days</option>
              <option value={90}>Last 90 days</option>
              <option value={365}>Last 12 months</option>
            </select>

            <button
              type="button"
              className={`kg-toggle-pill${onlyUpdates ? " active" : ""}`}
              onClick={() => setOnlyUpdates((v) => !v)}
            >
              {onlyUpdates ? "Showing Edits (rev 2+)" : "Showing All (New + Edits)"}
            </button>
          </div>

          <Await state={brainChanges} skeleton={3}>
            {(d) => {
              const rows = onlyUpdates ? d.items.filter((x) => x.change === "updated") : d.items;
              const shown = rows.length ? rows : d.items;
              return shown.length ? (
                <div className="stack">
                  <p className="muted small tabular-nums">
                    Showing {shown.length} Markdown revision{shown.length === 1 ? "" : "s"} (
                    {d.updatedCount} multi-revision edits in last {d.days} days)
                  </p>
                  {shown.map((item) => (
                    <article
                      key={item.id}
                      className="chg-card"
                      data-testid={`chg-item-${item.pageId}`}
                    >
                      <header className="chg-card-head">
                        <div className="chg-card-title-col">
                          <div className="chg-badges">
                            <span
                              className={`chip${item.change === "updated" ? " t-progress" : ""}`}
                            >
                              {item.change === "updated"
                                ? `Updated · rev ${item.prevRevision ?? item.revision - 1} -> rev ${item.revision}`
                                : `New · rev ${item.revision}`}
                            </span>
                            <span className="chip">{item.brainName}</span>
                            {item.departmentName !== item.brainName ? (
                              <span className="muted small">{item.departmentName}</span>
                            ) : null}
                          </div>
                          <h3>
                            <Link to={pageLink(item.brainId, item.pageId)}>{item.title}</Link>
                          </h3>
                        </div>
                        <div className="chg-card-meta tabular-nums">
                          <span className="chg-date">
                            <Calendar size={12} aria-hidden /> {fmtDateTime(item.at, locale)} (
                            {ago(item.at)})
                          </span>
                          <div className="row" style={{ gap: 6 }}>
                            <Link
                              to={`/brains/${encodeURIComponent(item.brainId)}/pages/${encodeURIComponent(item.pageId)}/versions`}
                              className="btn ghost sm"
                            >
                              Compare Revisions
                            </Link>
                            <Link to={pageLink(item.brainId, item.pageId)} className="btn soft sm">
                              Open .md <ExternalLink size={12} aria-hidden />
                            </Link>
                          </div>
                        </div>
                      </header>
                      <VisualMarkdownDiff
                        lines={item.diff}
                        label={`Markdown diff for ${item.title} revision ${item.revision}`}
                        compact
                      />
                    </article>
                  ))}
                </div>
              ) : (
                <Empty title="No Markdown changes in this window">
                  Widen the date range or edit any Markdown page to see instant visual diffs here.
                </Empty>
              );
            }}
          </Await>
        </div>
      ) : null}

      {/* TAB 2: GITHUB REPOSITORY .MD TRACKER */}
      {tab === "repo" ? (
        <div className="stack">
          <form className="chg-repo-form" onSubmit={onCheckRepo}>
            <div className="field">
              <label htmlFor="repo-name">GitHub Repository (owner/repo)</label>
              <input
                id="repo-name"
                className="input"
                value={repoInput}
                onChange={(e) => setRepoInput(e.target.value)}
                placeholder="mysticalsin/secondary"
              />
            </div>
            <div className="field" style={{ maxWidth: 180 }}>
              <label htmlFor="repo-branch">Branch</label>
              <input
                id="repo-branch"
                className="input"
                value={branchInput}
                onChange={(e) => setBranchInput(e.target.value)}
                placeholder="main"
              />
            </div>
            <button type="submit" className="btn primary" style={{ alignSelf: "flex-end" }}>
              <RefreshCw size={14} aria-hidden /> Check .md Changes
            </button>
          </form>

          <Await state={repoChanges} skeleton={3}>
            {(r) =>
              !r.ok ? (
                <Empty title="Could not load repository commits">
                  {r.reason ?? "Verify the repository name and branch."}
                </Empty>
              ) : r.commits.length ? (
                <div className="stack">
                  <p className="muted small tabular-nums">
                    Found {r.commits.length} recent commit{r.commits.length === 1 ? "" : "s"}{" "}
                    modifying Markdown files in{" "}
                    <strong>
                      {r.repo}@{r.branch}
                    </strong>
                  </p>
                  {r.commits.map((commit) => (
                    <article key={commit.sha} className="chg-card">
                      <header className="chg-card-head">
                        <div className="chg-card-title-col">
                          <div className="chg-badges">
                            <span className="chip t-progress tabular-nums">{commit.shortSha}</span>
                            <span className="chip">{commit.author}</span>
                            <span className="vdiff-pill add">+{commit.totalAdditions}</span>
                            <span className="vdiff-pill del">-{commit.totalDeletions}</span>
                          </div>
                          <h3>{commit.title}</h3>
                        </div>
                        <div className="chg-card-meta tabular-nums">
                          <span className="chg-date">
                            <Calendar size={12} aria-hidden /> {fmtDateTime(commit.date, locale)} (
                            {ago(commit.date)})
                          </span>
                          <a
                            href={commit.url}
                            target="_blank"
                            rel="noreferrer noopener"
                            className="btn soft sm"
                          >
                            View on GitHub <ExternalLink size={12} aria-hidden />
                          </a>
                        </div>
                      </header>
                      <div className="stack">
                        {commit.files.map((f) => (
                          <div key={f.filename} className="chg-repo-file">
                            <div className="chg-repo-file-head">
                              <code>{f.filename}</code>
                              <span className="muted small tabular-nums">
                                {f.status} · +{f.additions} / -{f.deletions}
                              </span>
                            </div>
                            {f.diff.length ? (
                              <VisualMarkdownDiff
                                lines={f.diff}
                                label={`Diff for ${f.filename} in ${commit.shortSha}`}
                                compact
                              />
                            ) : (
                              <p className="muted small">
                                Patch omitted by GitHub API (large file).
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <Empty title="No recent .md commits found">
                  None of the latest commits on {r.repo}@{r.branch} modified Markdown (.md / .mdx)
                  files.
                </Empty>
              )
            }
          </Await>
        </div>
      ) : null}
    </div>
  );
}
