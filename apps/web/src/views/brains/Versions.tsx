// Page Revision History & Visual Markdown Comparator (/brains/:id/pages/:pid/versions).
// Shows exact dates, inline visual diffs per revision, arbitrary "Compare rev A vs rev B" side-by-side
// diff studio, and audited editor Hide / Restore controls.
import { Calendar, EyeOff, GitCompare, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ApiError } from "../../api";
import { Await, Empty, ErrorBox, Skeleton } from "../../components/ui";
import {
  computeMarkdownDiff,
  type DiffLine,
  VisualMarkdownDiff,
} from "../../components/VisualMarkdownDiff";
import { useI18n } from "../../i18n";
import { ago } from "../../lib/time";
import { useApp } from "../../state";
import { useApi } from "../../useApi";
import { wikiApi } from "../wiki/api";
import type { WikiRevision } from "../wiki/types";
import { v3 } from "./api";
import { BrainFrame } from "./shared";
import type { Version } from "./types";

function fmtFull(iso: string, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 16);
  }
}

function CompareStudio({ id, pid, versions }: { id: string; pid: string; versions: Version[] }) {
  const { locale } = useI18n();
  const visible = versions.filter((v) => !v.hidden);
  const [fromRev, setFromRev] = useState<number>(visible[1]?.revision ?? visible[0]?.revision ?? 1);
  const [toRev, setToRev] = useState<number>(visible[0]?.revision ?? 1);
  const [diff, setDiff] = useState<DiffLine[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (visible.length < 2) return;
    let alive = true;
    setLoading(true);
    setErr(null);
    Promise.all([wikiApi.page(id, pid, fromRev), wikiApi.page(id, pid, toRev)])
      .then(([a, b]) => {
        if (!alive) return;
        setDiff(computeMarkdownDiff(a.markdown, b.markdown));
      })
      .catch((e) => {
        if (!alive) return;
        setErr(e instanceof ApiError ? e.reason : "Could not load revision snapshots.");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [id, pid, fromRev, toRev, visible.length]);

  if (visible.length < 2) return null;

  return (
    <div className="ver-compare" data-testid="version-compare-studio">
      <div className="ver-compare-head">
        <h4>
          <GitCompare size={15} aria-hidden /> Compare Revisions Visually
        </h4>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <label className="small muted" htmlFor="cmp-from">
            From:
          </label>
          <select
            id="cmp-from"
            className="select"
            value={fromRev}
            onChange={(e) => setFromRev(Number(e.target.value))}
          >
            {visible.map((v) => (
              <option key={v.revision} value={v.revision}>
                rev {v.revision} ({fmtFull(v.at, locale)})
              </option>
            ))}
          </select>
          <label className="small muted" htmlFor="cmp-to">
            To:
          </label>
          <select
            id="cmp-to"
            className="select"
            value={toRev}
            onChange={(e) => setToRev(Number(e.target.value))}
          >
            {visible.map((v) => (
              <option key={v.revision} value={v.revision}>
                rev {v.revision} ({fmtFull(v.at, locale)})
              </option>
            ))}
          </select>
        </div>
      </div>
      {loading ? <Skeleton n={2} /> : null}
      {err ? <ErrorBox message={err} /> : null}
      {!loading && diff ? (
        <VisualMarkdownDiff
          lines={diff}
          label={`Diff comparing revision ${fromRev} to revision ${toRev}`}
          defaultMode="split"
        />
      ) : null}
    </div>
  );
}

function Row({
  id,
  pid,
  v,
  revDiff,
  current,
  onDone,
}: {
  id: string;
  pid: string;
  v: Version;
  revDiff: WikiRevision | undefined;
  current: boolean;
  onDone: () => void;
}) {
  const { t, locale } = useI18n();
  const { say } = useApp();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
      say(ok);
      setAsking(false);
      setReason("");
      onDone();
    } catch (e) {
      setErr(e instanceof ApiError ? e.reason : t("common.failed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className={`ver${v.hidden ? " is-hidden" : ""}`}>
      <div className="ver-main" style={{ width: "100%" }}>
        <div className="ver-top-row">
          <div>
            <p>
              <b>{t("b3.ver.rev", { n: v.revision })}</b>{" "}
              {current ? <span className="chip t-progress">{t("b3.ver.current")}</span> : null}
              {v.hidden ? (
                <span className="chip t-attn">
                  <EyeOff size={12} aria-hidden /> {t("b3.ver.hidden")}
                </span>
              ) : null}
            </p>
            <p className="muted small tabular-nums">
              <Calendar size={11} aria-hidden /> {fmtFull(v.at, locale)} ({ago(v.at)})
              {v.actor ? ` · ${v.actor}` : ""}
            </p>
          </div>
          <div className="row">
            {v.hidden ? (
              <button
                type="button"
                className="btn sm"
                disabled={busy}
                onClick={() => run(() => v3.restore(id, pid, v.revision), t("b3.ver.restored"))}
              >
                <RotateCcw size={14} aria-hidden /> {t("b3.ver.restore")}
                <span className="sr-only"> {t("b3.ver.rev", { n: v.revision })}</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn sm"
                disabled={busy || current}
                aria-describedby={current ? `cur-${v.revision}` : undefined}
                onClick={() => setAsking(true)}
              >
                <EyeOff size={14} aria-hidden /> {t("b3.ver.hide")}
                <span className="sr-only"> {t("b3.ver.rev", { n: v.revision })}</span>
              </button>
            )}
            {current ? (
              <span id={`cur-${v.revision}`} className="muted small">
                {t("b3.ver.nocurrent")}
              </span>
            ) : null}
          </div>
        </div>

        {v.hidden && v.reason ? (
          <p className="ver-why">
            {t("b3.ver.reason")} {v.reason}
            {v.hiddenBy ? <span className="muted"> · {v.hiddenBy}</span> : null}
          </p>
        ) : null}
        {err ? (
          <div className="errorbox" role="alert">
            {err}
          </div>
        ) : null}
        {asking ? (
          <form
            className="ver-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (reason.trim())
                run(() => v3.hide(id, pid, v.revision, reason.trim()), t("b3.ver.hid"));
            }}
          >
            <div className="field">
              <label htmlFor={`why-${v.revision}`}>{t("b3.ver.why")}</label>
              <input
                id={`why-${v.revision}`}
                className="input"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
            <button type="submit" className="btn sm primary" disabled={busy || !reason.trim()}>
              {t("b3.ver.hide.go")}
            </button>
            <button type="button" className="btn sm ghost" onClick={() => setAsking(false)}>
              {t("common.cancel")}
            </button>
          </form>
        ) : null}

        {!v.hidden && revDiff?.diff.length ? (
          <details open={current} className="ver-diff-details">
            <summary className="small muted">Visual Markdown diff for rev {v.revision}</summary>
            <VisualMarkdownDiff
              lines={revDiff.diff}
              label={`Markdown diff for revision ${v.revision}`}
              compact
            />
          </details>
        ) : null}
      </div>
    </li>
  );
}

export function VersionsPage() {
  const { id = "", pid = "" } = useParams();
  const { t } = useI18n();
  const list = useApi(() => v3.versions(id, pid), [id, pid]);
  const history = useApi(() => wikiApi.history(id, pid), [id, pid]);
  const histByRev = new Map((history.data ?? []).map((r) => [r.revision, r]));

  return (
    <BrainFrame id={id} title={t("b3.ver.title")}>
      {() => (
        <section className="card stack" aria-labelledby="ver-h">
          <div className="ver-head-row">
            <div>
              <h3 id="ver-h">{t("b3.ver.title")}</h3>
              <p className="muted">{t("b3.ver.lead")}</p>
            </div>
            <div className="row" style={{ gap: 8 }}>
              <Link className="btn soft sm" to="/changes">
                All .md Changes
              </Link>
              <Link
                className="btn ghost sm"
                to={`/brains/${encodeURIComponent(id)}/pages/${encodeURIComponent(pid)}`}
              >
                {t("b3.ver.page", { id: pid })}
              </Link>
            </div>
          </div>

          <Await state={list} skeleton={3}>
            {({ versions }) =>
              versions.length ? (
                <div className="stack">
                  <CompareStudio id={id} pid={pid} versions={versions} />
                  <ul className="vers">
                    {versions.map((v, i) => (
                      <Row
                        key={v.revision}
                        id={id}
                        pid={pid}
                        v={v}
                        revDiff={histByRev.get(v.revision)}
                        current={i === 0}
                        onDone={() => {
                          list.reload();
                          history.reload();
                        }}
                      />
                    ))}
                  </ul>
                </div>
              ) : (
                <Empty title={t("b3.ver.empty")} />
              )
            }
          </Await>
        </section>
      )}
    </BrainFrame>
  );
}
