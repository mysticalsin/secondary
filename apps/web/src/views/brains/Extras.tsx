import { Calendar, FileDiff, RotateCcw } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ApiError } from "../../api";
import { Await, Empty, ErrorBox, fmtDate } from "../../components/ui";
import { VisualMarkdownDiff } from "../../components/VisualMarkdownDiff";
import { useI18n } from "../../i18n";
import { pageLink } from "../../lib/links";
import { ago } from "../../lib/time";
import { useApp } from "../../state";
import { useApi } from "../../useApi";
import { brainExtraApi, changesApi } from "../mcp/api";
import { BrainFrame } from "./shared";

/** What changed in this brain recently, with inline visual Markdown diffs and exact dates. */
export function ActivityPage() {
  const { id = "" } = useParams();
  const { t, locale } = useI18n();
  const feed = useApi(() => changesApi.brains({ brain: id, days: 90, limit: 30 }), [id]);
  return (
    <BrainFrame id={id} title={t("v4.activity")}>
      <div className="stack">
        <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
          <p className="muted small">
            Visual Markdown revisions in this brain over the last 90 days.
          </p>
          <Link to="/changes" className="btn soft sm">
            <FileDiff size={13} aria-hidden /> All Brains &amp; Repo Diffs
          </Link>
        </div>
        <Await state={feed} skeleton={3}>
          {(d) =>
            d.items.length ? (
              <div className="stack">
                {d.items.map((c) => (
                  <article key={c.id} className="chg-card">
                    <header className="chg-card-head">
                      <div className="chg-card-title-col">
                        <div className="chg-badges">
                          <span className={`chip${c.change === "updated" ? " t-progress" : ""}`}>
                            {c.change === "updated"
                              ? `Updated · rev ${c.prevRevision ?? c.revision - 1} -> rev ${c.revision}`
                              : `New · rev ${c.revision}`}
                          </span>
                          <span className="vdiff-pill add">+{c.added}</span>
                          <span className="vdiff-pill del">-{c.removed}</span>
                        </div>
                        <h3>
                          <Link to={pageLink(id, c.pageId)}>{c.title}</Link>
                        </h3>
                      </div>
                      <div className="chg-card-meta tabular-nums">
                        <span className="chg-date">
                          <Calendar size={12} aria-hidden />{" "}
                          {new Intl.DateTimeFormat(locale, {
                            dateStyle: "medium",
                            timeStyle: "short",
                          }).format(new Date(c.at))}{" "}
                          ({ago(c.at)})
                        </span>
                        <Link
                          to={`/brains/${encodeURIComponent(id)}/pages/${encodeURIComponent(c.pageId)}/versions`}
                          className="btn ghost sm"
                        >
                          Compare Revisions
                        </Link>
                      </div>
                    </header>
                    <VisualMarkdownDiff
                      lines={c.diff}
                      label={`Markdown diff for ${c.title}`}
                      compact
                    />
                  </article>
                ))}
              </div>
            ) : (
              <Empty title={t("v4.activity.empty")}>{t("v4.activity.empty.lead")}</Empty>
            )
          }
        </Await>
      </div>
    </BrainFrame>
  );
}

/** Real archived pages list with audited 1-click Restore. */
export function TrashPage() {
  const { id = "" } = useParams();
  const { t } = useI18n();
  const { say } = useApp();
  const trash = useApi(() => brainExtraApi.trash(id), [id]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const restore = async (pageId: string) => {
    setBusyId(pageId);
    setErr(null);
    try {
      await brainExtraApi.restoreArchived(id, pageId);
      say(t("ent.trash.restored"));
      trash.reload();
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : t("common.failed"));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <BrainFrame id={id} title={t("v4.trash")}>
      {err ? <ErrorBox message={err} /> : null}
      <Await state={trash} skeleton={2}>
        {(d) =>
          d.items.length ? (
            <ul className="rows">
              {d.items.map((p) => (
                <li key={p.id} className="rowline">
                  <div>
                    <strong>{p.title}</strong>
                    <p className="muted small">
                      {p.type} · rev {p.revision} · {fmtDate(p.updatedAt)}
                    </p>
                    {p.summary ? <p className="muted small">{p.summary}</p> : null}
                  </div>
                  {d.canRestore ? (
                    <button
                      type="button"
                      className="btn soft sm"
                      disabled={busyId === p.id}
                      onClick={() => restore(p.id)}
                    >
                      <RotateCcw size={14} aria-hidden /> {t("ent.trash.restore")}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <Empty title={t("v4.trash.title")}>{t("v4.trash.lead")}</Empty>
          )
        }
      </Await>
    </BrainFrame>
  );
}
