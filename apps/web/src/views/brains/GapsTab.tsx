// Brain Knowledge Gaps tab: lists real unanswered questions & manual gaps, lets contributors
// add new gaps or start a draft page directly into review, and lets managers dismiss resolved gaps.
import { FilePlus2, HelpCircle, Plus, X } from "lucide-react";
import { type FormEvent, useState } from "react";
import { ApiError } from "../../api";
import { Await, Empty, ErrorBox } from "../../components/ui";
import { useI18n } from "../../i18n";
import { ago } from "../../lib/time";
import { useApp } from "../../state";
import { useApi } from "../../useApi";
import { brainExtraApi } from "../mcp/api";
import { QUESTIONS_CHANGED } from "../waiting/events";

export function GapsTab({ brainId }: { brainId: string }) {
  const { t } = useI18n();
  const { say } = useApp();
  const data = useApi(() => brainExtraApi.gaps(brainId, "open"), [brainId]);
  const [question, setQuestion] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!question.trim()) return;
    setErr(null);
    try {
      await brainExtraApi.addGap(brainId, question.trim());
      setQuestion("");
      data.reload();
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : t("common.failed"));
    }
  };

  const start = async (gapId: string, q: string) => {
    setBusyId(gapId);
    setErr(null);
    try {
      await brainExtraApi.startGapPage(brainId, gapId, q);
      say(t("ent.gaps.started"));
      window.dispatchEvent(new Event(QUESTIONS_CHANGED));
      data.reload();
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : t("common.failed"));
    } finally {
      setBusyId(null);
    }
  };

  const dismiss = async (gapId: string) => {
    setBusyId(gapId);
    try {
      await brainExtraApi.dismissGap(brainId, gapId);
      data.reload();
    } catch (ex) {
      setErr(ex instanceof ApiError ? ex.reason : t("common.failed"));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="stack" aria-labelledby="gaps-h">
      <div>
        <h2 id="gaps-h">
          <HelpCircle size={17} aria-hidden /> {t("ent.gaps.title")}
        </h2>
        <p className="muted">{t("ent.gaps.lead")}</p>
      </div>

      {data.data?.canContribute ? (
        <form className="row" onSubmit={add}>
          <input
            className="input"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={t("ent.gaps.addPlaceholder")}
            aria-label={t("ent.gaps.addPlaceholder")}
            maxLength={200}
          />
          <button type="submit" className="btn soft sm" disabled={question.trim().length < 4}>
            <Plus size={14} aria-hidden /> {t("ent.gaps.addBtn")}
          </button>
        </form>
      ) : null}

      {err ? <ErrorBox message={err} /> : null}

      <Await state={data} skeleton={2}>
        {(d) =>
          d.gaps.length ? (
            <ul className="rows">
              {d.gaps.map((g) => (
                <li key={g.id} className="rowline">
                  <div>
                    <strong>{g.question}</strong>
                    <p className="muted small">
                      {t("ent.genui.gaps.hits", { n: g.hits })} · {ago(g.lastAt)}
                    </p>
                  </div>
                  <div className="row">
                    {d.canContribute ? (
                      <button
                        type="button"
                        className="btn primary sm"
                        disabled={busyId === g.id}
                        onClick={() => start(g.id, g.question)}
                      >
                        <FilePlus2 size={14} aria-hidden /> {t("ent.gaps.startPage")}
                      </button>
                    ) : null}
                    {d.canManage ? (
                      <button
                        type="button"
                        className="btn ghost sm"
                        disabled={busyId === g.id}
                        onClick={() => dismiss(g.id)}
                      >
                        <X size={14} aria-hidden /> {t("ent.gaps.dismiss")}
                      </button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title={t("ent.genui.gaps.empty")} />
          )
        }
      </Await>
    </section>
  );
}
