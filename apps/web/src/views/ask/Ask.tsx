import {
  ArrowUp,
  BookOpen,
  Brain,
  Check,
  Copy,
  FilePlus2,
  Lock,
  Plug,
  Sparkles,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError } from "../../api";
import { type Key, useI18n } from "../../i18n";
import { useDraft } from "../../lib/autosave";
import { AnswerMd } from "../../lib/md";
import { useReveal } from "../../lib/reveal";
import { swrInvalidate } from "../../lib/swr";
import { useApp } from "../../state";
import { askStream, ux2 } from "../../uxv2/api";
import type { AskCitation, AskMcpCitation, AskMemoryCitation, AskUsage } from "../../uxv2/types";
import { v3 } from "../brains/api";
import type { BrainCard } from "../brains/types";
import { memoryApi } from "../mcp/api";

interface Run {
  question: string;
  scope: string;
  status: "streaming" | "done" | "error";
  stage: string | null;
  citations: AskCitation[];
  memoryCitations: AskMemoryCitation[];
  mcpCitations: AskMcpCitation[];
  answer: { markdown: string; unknown: boolean } | null;
  usage: AskUsage | null;
  error: string | null;
}

const ROLE_IDEAS: Record<string, [Key, Key, Key]> = {
  ceo: ["ask.q.ceo.1", "ask.q.ceo.2", "ask.q.ceo.3"],
  head_bid: ["ask.q.bid.1", "ask.q.bid.2", "ask.q.bid.3"],
  acme_lead: ["ask.q.acct.1", "ask.q.acct.2", "ask.q.acct.3"],
  consultant: ["ask.q.cons.1", "ask.q.cons.2", "ask.q.cons.3"],
  reviewer: ["ask.q.rev.1", "ask.q.rev.2", "ask.q.rev.3"],
  platform_admin: ["ask.q.adm.1", "ask.q.adm.2", "ask.q.adm.3"],
  auditor: ["ask.q.adm.1", "ask.q.adm.2", "ask.q.adm.3"],
};
const DEFAULT_IDEAS: [Key, Key, Key] = ["ask.q.def.1", "ask.q.def.2", "ask.q.def.3"];

const STAGE_KEY: Record<string, Key> = {
  index: "ask.stage.index",
  read: "ask.stage.read",
  write: "ask.stage.write",
};

export function brainLink(c: { workspaceId: string; pageId: string }): string {
  return `/brains/${encodeURIComponent(c.workspaceId)}/pages/${encodeURIComponent(c.pageId)}`;
}

function buildFollowUps(run: Run): string[] {
  const out: string[] = [];
  if (run.citations[0]) {
    out.push(`What risks or open decisions relate to ${run.citations[0].title}?`);
  }
  if (run.memoryCitations[0]) {
    out.push(`What changed recently in ${run.memoryCitations[0].brainLabel} about this topic?`);
  }
  if (run.citations.length > 1 && run.citations[1]) {
    out.push(`Compare ${run.citations[0]?.title ?? ""} and ${run.citations[1].title}`);
  }
  return out.slice(0, 3);
}

function Answer({
  run,
  onRetry,
  onFollowUp,
}: {
  run: Run;
  onRetry: () => void;
  onFollowUp: (q: string) => void;
}) {
  const { t } = useI18n();
  const { say } = useApp();
  const md = run.answer?.markdown ?? "";
  const { shown, revealing } = useReveal(md, !!run.answer && !run.answer.unknown);
  const [saved, setSaved] = useState(false);
  const [remembered, setRemembered] = useState(false);
  const [copied, setCopied] = useState(false);

  const save = async () => {
    try {
      await v3.pushPage("me", {
        title: run.question.slice(0, 120),
        markdown: `# ${run.question.slice(0, 120)}\n\n${md}\n\n${run.citations.map((c) => `- ${c.title}`).join("\n")}`,
      });
      setSaved(true);
      say(t("ask.saved"));
    } catch (e) {
      say(e instanceof ApiError ? e.reason : t("ask.failed"));
    }
  };

  const remember = async () => {
    const targetBrain = run.scope || "me";
    try {
      const cleanSummary = md.replace(/\s+/g, " ").trim().slice(0, 900);
      const res = await memoryApi.retain(targetBrain, {
        content: `${run.question}: ${cleanSummary}`,
        type: "world",
        context: "Saved from Ask",
        autoSupersede: true,
      });
      setRemembered(true);
      swrInvalidate();
      say(`Saved to ${targetBrain === "me" ? "Personal" : targetBrain} memory.`, {
        undoLabel: "Undo",
        undo: async () => {
          await memoryApi.archiveUnit(targetBrain, res.unit.id);
          setRemembered(false);
          swrInvalidate();
        },
      });
    } catch (e) {
      say(e instanceof ApiError ? e.reason : t("ask.failed"));
    }
  };

  const copyMarkdown = async () => {
    const citeLines = [
      ...run.citations.map((c) => `- [Wiki] ${c.title}`),
      ...run.memoryCitations.map((m) => `- [Memory: ${m.brainLabel}] ${m.text}`),
    ];
    const full = `## ${run.question}\n\n${md}${citeLines.length ? `\n\n### Sources\n${citeLines.join("\n")}` : ""}`;
    try {
      await navigator.clipboard?.writeText(full);
      setCopied(true);
      say("Copied answer with citations.");
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      say("Clipboard unavailable in this browser context.");
    }
  };

  if (run.status === "error")
    return (
      <div className="errorbox" role="alert">
        <div>{run.error}</div>
        <button type="button" className="btn sm" style={{ marginTop: 8 }} onClick={onRetry}>
          {t("common.retry")}
        </button>
      </div>
    );

  if (run.answer?.unknown && !run.mcpCitations.length && !run.memoryCitations.length)
    return (
      <div className="unknown assemble" data-testid="unknown">
        <Lock size={18} aria-hidden />
        <div>
          <h3>{t("ask.unknown.title")}</h3>
          <p>{t("ask.unknown.lead")}</p>
          <div className="row" style={{ marginTop: 12 }}>
            <Link className="btn" to="/brains/me">
              <FilePlus2 size={16} aria-hidden /> {t("ask.unknown.capture")}
            </Link>
          </div>
        </div>
      </div>
    );

  const followUps = run.status === "done" && !revealing ? buildFollowUps(run) : [];

  return (
    <>
      {run.answer ? (
        <div className="answer" data-testid="answer">
          <div className="answer-text" aria-hidden={revealing}>
            <AnswerMd md={shown} />
            {revealing ? <span className="caret" aria-hidden /> : null}
          </div>
          {revealing ? (
            <div className="sr-only" role="status">
              {md}
            </div>
          ) : null}
        </div>
      ) : null}
      {run.citations.length ? (
        <div className="cites" role="group" aria-label={t("ask.sources")}>
          {run.citations.map((c, i) => (
            <Link
              key={`${c.workspaceId}:${c.pageId}`}
              className="cite-chip assemble"
              style={{ animationDelay: `${i * 70}ms` }}
              to={brainLink(c)}
            >
              <BookOpen size={14} aria-hidden />
              {c.title}
            </Link>
          ))}
        </div>
      ) : null}
      {run.memoryCitations.length ? (
        <div
          className="ask-mem-cites"
          role="region"
          aria-label="Brain memory recall"
          data-testid="ask-memory-citations"
        >
          <h4>
            <Brain size={14} aria-hidden /> Grounded Brain Memory ({run.memoryCitations.length})
          </h4>
          <ul>
            {run.memoryCitations.map((mc) => (
              <li key={mc.id} className="ask-mem-card">
                <div className="ask-mem-head">
                  <Link to={`/brains/${encodeURIComponent(mc.workspaceId)}?tab=memory`}>
                    <strong>{mc.brainLabel}</strong>
                  </Link>
                  <span className="ag-badge">{mc.bankType.replace("_", " ")}</span>
                  <span className="muted small tabular-nums">proof {mc.proofCount}</span>
                </div>
                <p>{mc.text}</p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {run.mcpCitations.length ? (
        <div className="ask-mcp-cites" role="region" aria-label={t("ent.ask.mcpResults")}>
          <h4>
            <Plug size={14} aria-hidden /> {t("ent.ask.mcpResults")}
          </h4>
          <ul>
            {run.mcpCitations.map((mc) => (
              <li key={`${mc.connectionId}:${mc.tool}`} className="ask-mcp-card">
                <div className="ask-mcp-head">
                  <strong>{mc.connectionName}</strong>
                  <code>{mc.tool}</code>
                  <span className="muted small tabular-nums">{mc.latencyMs} ms</span>
                </div>
                <p>{mc.excerpt}</p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {run.status === "done" && run.answer && !revealing ? (
        <div className="ask-action-bar">
          <button type="button" className="btn sm ghost" onClick={copyMarkdown}>
            {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}{" "}
            {copied ? "Copied" : "Copy with citations"}
          </button>
          <button
            type="button"
            className="btn sm ghost"
            onClick={remember}
            disabled={remembered}
            data-testid="ask-remember-btn"
          >
            <Brain size={13} aria-hidden />{" "}
            {remembered ? "Saved in memory" : "Remember in Brain Memory"}
          </button>
          <button type="button" className="btn sm ghost" onClick={save} disabled={saved}>
            {saved ? t("ask.savedbtn") : t("ask.save")}
          </button>
        </div>
      ) : null}
      {followUps.length ? (
        <div className="ask-followups" role="group" aria-label="Suggested follow-up questions">
          <span className="muted small">
            <Sparkles size={12} aria-hidden /> Follow up:
          </span>
          {followUps.map((fq) => (
            <button
              key={fq}
              type="button"
              className="ask-followup-chip"
              onClick={() => onFollowUp(fq)}
            >
              {fq}
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}

function UsageFooter({ u }: { u: AskUsage }) {
  const { t, locale } = useI18n();
  const nf = new Intl.NumberFormat(locale);
  return (
    <footer className="usage-foot" data-testid="usage-foot">
      <p>
        <span className="tabular-nums">
          {t("ask.usage.used", { n: nf.format(u.inputTokens + u.outputTokens) })}
        </span>
        <span className="saved tabular-nums">
          {t("ask.usage.saved", { pct: Math.round(u.savedPct * 100) })}
        </span>
      </p>
      <details>
        <summary>{t("ask.usage.how")}</summary>
        <p className="muted">
          {t("ask.usage.detail", {
            read: nf.format(u.indexTokensRead),
            full: nf.format(u.fullContextEstimate),
          })}{" "}
          {u.processor === "anthropic" ? t("ask.proc.ai") : t("ask.proc.det")}
        </p>
      </details>
    </footer>
  );
}

export function Ask() {
  const { t } = useI18n();
  const { me } = useApp();
  const role = me?.principal.roleIds[0] ?? "";
  const [served, setServed] = useState<string[] | null | "failed">(null);
  const [brains, setBrains] = useState<BrainCard[]>([]);
  const [scope, setScope] = useState("");
  useEffect(() => {
    let live = true;
    ux2
      .suggestions()
      .then((r) => live && setServed(r.questions.map((x) => x.q)))
      .catch(() => live && setServed("failed"));
    v3.brains()
      .then((r) => live && setBrains(r.brains))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const fixed = (ROLE_IDEAS[role] ?? DEFAULT_IDEAS).map((k) => t(k));
  const ideas = served === null ? [] : served === "failed" ? fixed : served;
  const draft = useDraft("ask.query", "");
  const text = draft.value;
  const setText = draft.setValue;
  const [includeMcp, setIncludeMcp] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const abort = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => () => abort.current?.abort(), []);

  const ask = useCallback(
    async (question: string) => {
      const qn = question.trim();
      if (!qn) return;
      abort.current?.abort();
      draft.clearDraft();
      const ctl = new AbortController();
      abort.current = ctl;
      setRun({
        question: qn,
        scope,
        status: "streaming",
        stage: null,
        citations: [],
        memoryCitations: [],
        mcpCitations: [],
        answer: null,
        usage: null,
        error: null,
      });
      try {
        for await (const ev of askStream(qn, ctl.signal, {
          includeMcp,
          ...(scope ? { scope } : {}),
        })) {
          if (ctl.signal.aborted) return;
          setRun((r) => {
            if (!r) return r;
            switch (ev.event) {
              case "status":
                return { ...r, stage: ev.data.stage };
              case "citation":
                return { ...r, citations: [...r.citations, ev.data] };
              case "memory_citation":
                return { ...r, memoryCitations: [...r.memoryCitations, ev.data] };
              case "mcp_citation":
                return { ...r, mcpCitations: [...r.mcpCitations, ev.data] };
              case "answer":
                return { ...r, answer: ev.data };
              case "usage":
                return { ...r, usage: ev.data };
              case "done":
                return { ...r, status: "done", stage: null };
              default:
                return r;
            }
          });
        }
        setRun((r) => (r && r.status === "streaming" ? { ...r, status: "done", stage: null } : r));
      } catch (e) {
        if (ctl.signal.aborted) return;
        setRun((r) =>
          r
            ? {
                ...r,
                status: "error",
                error: e instanceof ApiError ? e.reason : t("ask.failed"),
              }
            : r,
        );
      }
    },
    [t, includeMcp, scope, draft.clearDraft],
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void ask(text);
  };

  const streaming = run?.status === "streaming";
  const stageText = run?.stage
    ? t(STAGE_KEY[run.stage] ?? "ask.stage.index", { n: run.citations.length })
    : t("ask.stage.index");

  return (
    <div className="page ask-page" data-started={run ? "1" : "0"}>
      <section aria-labelledby="ask-title" className="ask-hero">
        <h2 id="ask-title">{t("ask2.title")}</h2>
        <form onSubmit={submit} className="ask-form" role="search">
          <label htmlFor="ask-input" className="sr-only">
            {t("ask.label")}
          </label>
          <input
            id="ask-input"
            ref={input}
            className="ask-input"
            placeholder={run ? t("ask2.ph.next") : t("ask2.ph")}
            value={text}
            autoComplete="off"
            onChange={(e) => setText(e.target.value)}
          />
          <button
            type="submit"
            className="ask-go"
            disabled={streaming || !text.trim()}
            aria-label={t("ask2.send")}
          >
            <ArrowUp size={22} aria-hidden />
          </button>
        </form>
        <div className="ask-controls-row">
          {brains.length > 0 ? (
            <label className="ask-scope-select">
              <span className="muted small">Scope:</span>
              <select
                className="select sm"
                value={scope}
                onChange={(e) => setScope(e.target.value)}
                aria-label="Filter Ask by brain"
                data-testid="ask-scope-select"
              >
                <option value="">All admitted brains</option>
                {brains.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.id === "me" ? t("v4.personal") : b.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="ask-mcp-toggle">
            <input
              type="checkbox"
              checked={includeMcp}
              onChange={(e) => setIncludeMcp(e.target.checked)}
            />
            <Plug size={13} aria-hidden />
            <span>{t("ent.ask.includeMcp")}</span>
          </label>
        </div>
        {!run && ideas.length ? (
          <ul className="ideas" aria-label={t("ask2.ideas")}>
            {ideas.map((q) => (
              <li key={q}>
                <button
                  type="button"
                  onClick={() => {
                    setText(q);
                    void ask(q);
                  }}
                >
                  {q}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      {run ? (
        <section className="ask-result" aria-label={t("ask2.result")} aria-busy={streaming}>
          <h3 className="ask-q">{run.question}</h3>
          {streaming && !run.answer ? (
            <p className="stage" role="status" data-testid="stage">
              <span className="pulse" aria-hidden />
              {stageText}
            </p>
          ) : null}
          <Answer
            run={run}
            onRetry={() => void ask(run.question)}
            onFollowUp={(fq) => {
              setText(fq);
              void ask(fq);
            }}
          />
          {run.usage ? <UsageFooter u={run.usage} /> : null}
        </section>
      ) : null}
    </div>
  );
}
