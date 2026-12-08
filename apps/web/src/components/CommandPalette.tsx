// Keyboard-first ⌘K / Ctrl+K Command Palette + `?` Shortcuts Cheat Sheet.
// Instant navigation across Navigation, Adaptive Vision Lenses, admitted Brains (+ Memory tabs),
// live debounced Wiki page search, and live 4-way TEMPR Brain Memory recall.
import {
  BookOpen,
  Brain,
  Briefcase,
  ClipboardCheck,
  Compass,
  Cpu,
  FileDiff,
  FileText,
  Home,
  Keyboard,
  Network,
  Plug,
  Radar,
  Scale,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  User,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useI18n } from "../i18n";
import { brainLink, pageLink } from "../lib/links";
import { v3 } from "../views/brains/api";
import type { BrainCard } from "../views/brains/types";
import { memoryApi } from "../views/mcp/api";
import { wikiApi } from "../views/wiki/api";

interface CmdItem {
  id: string;
  group: "nav" | "lenses" | "brains" | "pages" | "memories";
  label: string;
  meta?: string;
  to: string;
  icon: typeof Home;
}

const SHORTCUTS: { keys: string; desc: string }[] = [
  { keys: "Cmd/Ctrl + K", desc: "Open command palette & federated memory recall" },
  { keys: "/", desc: "Focus search bar" },
  { keys: "N", desc: "Open quick capture on Home" },
  { keys: "G then H", desc: "Go to Adaptive Home" },
  { keys: "G then E", desc: "Go to ExCom Decision Room" },
  { keys: "G then G", desc: "Go to Hindsight Knowledge Graph" },
  { keys: "G then C", desc: "Go to Changes & Markdown Diffs" },
  { keys: "G then T", desc: "Go to Agent Beacon Telemetry & Security" },
  { keys: "G then B", desc: "Go to Department Brains & Use-Case Showcase" },
  { keys: "G then M", desc: "Go to MCP Hub & Connectors" },
  { keys: "G then W", desc: "Go to Waiting review queue" },
  { keys: "?", desc: "Show or hide keyboard shortcuts" },
  { keys: "Esc", desc: "Close open dialogs, menus, or palette" },
];

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

export function CommandPalette() {
  const { t } = useI18n();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [query, setQuery] = useState("");
  const [idx, setIdx] = useState(0);
  const [brains, setBrains] = useState<BrainCard[]>([]);
  const [hits, setHits] = useState<{ id: string; title: string; brainId: string }[]>([]);
  const [memHits, setMemHits] = useState<
    { id: string; text: string; bankType: string; brainId: string; brainName: string }[]
  >([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const chordRef = useRef<{ key: string; at: number } | null>(null);

  // Global ⌘K / Ctrl+K, `?`, `/`, and `G <dest>` keyboard-first shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShowHelp(false);
        setOpen((v) => !v);
        return;
      }
      if (e.key === "Escape") {
        chordRef.current = null;
        if (open) setOpen(false);
        if (showHelp) setShowHelp(false);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target) || open) return;

      if (e.key === "?") {
        e.preventDefault();
        setOpen(false);
        setShowHelp((v) => !v);
        return;
      }
      if (e.key === "/") {
        const searchEl = document.querySelector<HTMLInputElement>('input[type="search"]');
        if (searchEl) {
          e.preventDefault();
          searchEl.focus();
          searchEl.select();
        }
        return;
      }
      const lower = e.key.toLowerCase();
      const now = Date.now();
      if (chordRef.current && chordRef.current.key === "g" && now - chordRef.current.at < 900) {
        chordRef.current = null;
        const map: Record<string, string> = {
          h: "/",
          e: "/excom",
          g: "/graph",
          c: "/changes",
          t: "/beacon",
          b: "/brains",
          m: "/connectors",
          w: "/waiting",
          a: "/agent",
          s: "/settings",
        };
        const dest = map[lower];
        if (dest) {
          e.preventDefault();
          nav(dest);
        }
        return;
      }
      if (lower === "g") {
        chordRef.current = { key: "g", at: now };
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, showHelp, nav]);

  // Load admitted brains once opened
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setIdx(0);
    setHits([]);
    setMemHits([]);
    setTimeout(() => inputRef.current?.focus(), 10);
    v3.brains()
      .then((r) => setBrains(r.brains))
      .catch(() => {});
  }, [open]);

  // Debounced live page search + single-call federated 4-way TEMPR memory recall across all admitted brains
  useEffect(() => {
    const term = query.trim();
    if (!open || term.length < 2) {
      setHits([]);
      setMemHits([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (brains.length) {
        const targetBrains = brains.slice(0, 5);
        Promise.allSettled(
          targetBrains.map(async (b) => {
            const r = await wikiApi.search(b.id, term);
            return r.results.slice(0, 3).map((x) => ({
              id: x.pageId,
              title: x.title,
              brainId: b.id,
            }));
          }),
        ).then((settled) => {
          if (cancelled) return;
          const rows = settled
            .flatMap((s) => (s.status === "fulfilled" ? s.value : []))
            .slice(0, 6);
          setHits(rows);
        });
      }

      memoryApi
        .recallAll({ query: term, limit: 6 })
        .then((res) => {
          if (cancelled) return;
          setMemHits(
            res.results.slice(0, 6).map((h) => ({
              id: h.unit.id,
              text: h.unit.text.slice(0, 96),
              bankType: h.unit.bankType,
              brainId: h.brainId,
              brainName: h.brainId === "me" ? t("v4.personal") : h.brainName,
            })),
          );
        })
        .catch(() => {});
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, brains, t]);

  const items = useMemo<CmdItem[]>(() => {
    const q = query.trim().toLowerCase();
    const base: CmdItem[] = [
      { id: "nav:home", group: "nav", label: t("v4.home"), to: "/", icon: Home },
      {
        id: "nav:excom",
        group: "nav",
        label: "ExCom Decision Room",
        meta: "G E",
        to: "/excom",
        icon: Scale,
      },
      {
        id: "nav:graph",
        group: "nav",
        label: "Hindsight Knowledge Graph",
        meta: "G G",
        to: "/graph",
        icon: Network,
      },
      {
        id: "nav:changes",
        group: "nav",
        label: "Changes & Markdown Diffs",
        meta: "G C",
        to: "/changes",
        icon: FileDiff,
      },
      {
        id: "nav:beacon",
        group: "nav",
        label: "Agent Beacon Telemetry & Security",
        meta: "G T",
        to: "/beacon",
        icon: Radar,
      },
      {
        id: "nav:mcp",
        group: "nav",
        label: t("ent.mcp.title"),
        meta: "MCP",
        to: "/connectors",
        icon: Plug,
      },
      {
        id: "nav:waiting",
        group: "nav",
        label: t("v4.waiting"),
        to: "/waiting",
        icon: ClipboardCheck,
      },
      {
        id: "nav:agent",
        group: "nav",
        label: t("ent.home.customize"),
        to: "/agent",
        icon: Sparkles,
      },
      { id: "nav:brains", group: "nav", label: t("v4.allbrains"), to: "/brains", icon: BookOpen },
      {
        id: "nav:settings",
        group: "nav",
        label: t("v4.settings"),
        to: "/settings",
        icon: Settings,
      },
      {
        id: "lens:business",
        group: "lenses",
        label: `${t("ent.home.adaptive")}: ${t("ent.home.lens.business")}`,
        to: "/?lens=business",
        icon: Briefcase,
      },
      {
        id: "lens:delivery",
        group: "lenses",
        label: `${t("ent.home.adaptive")}: ${t("ent.home.lens.delivery")}`,
        to: "/?lens=delivery",
        icon: Cpu,
      },
      {
        id: "lens:client",
        group: "lenses",
        label: `${t("ent.home.adaptive")}: ${t("ent.home.lens.client")}`,
        to: "/?lens=client",
        icon: Briefcase,
      },
      {
        id: "lens:engineering",
        group: "lenses",
        label: `${t("ent.home.adaptive")}: ${t("ent.home.lens.engineering")}`,
        to: "/?lens=engineering",
        icon: Cpu,
      },
      {
        id: "lens:executive",
        group: "lenses",
        label: `${t("ent.home.adaptive")}: ${t("ent.home.lens.executive")}`,
        to: "/?lens=executive",
        icon: Compass,
      },
      {
        id: "lens:governance",
        group: "lenses",
        label: `${t("ent.home.adaptive")}: ${t("ent.home.lens.governance")}`,
        to: "/?lens=governance",
        icon: ShieldCheck,
      },
      {
        id: "lens:personal",
        group: "lenses",
        label: `${t("ent.home.adaptive")}: ${t("ent.home.lens.personal")}`,
        to: "/?lens=personal",
        icon: User,
      },
      ...brains.map((b) => ({
        id: `brain:${b.id}`,
        group: "brains" as const,
        label: b.id === "me" ? t("v4.personal") : b.name,
        meta: `${b.pages} pages`,
        to: brainLink(b.id),
        icon: BookOpen,
      })),
      ...brains.slice(0, 6).map((b) => ({
        id: `memtab:${b.id}`,
        group: "brains" as const,
        label: `${b.id === "me" ? t("v4.personal") : b.name} · Memory`,
        meta: "Memory",
        to: `${brainLink(b.id)}?tab=memory`,
        icon: Brain,
      })),
    ];
    const filtered = q
      ? base.filter((it) => `${it.label} ${it.meta ?? ""}`.toLowerCase().includes(q))
      : base.filter((it) => !it.id.startsWith("memtab:"));
    const memItems: CmdItem[] = memHits.map((m) => ({
      id: `mem:${m.brainId}:${m.id}`,
      group: "memories",
      label: m.text,
      meta: `${m.brainName} · ${m.bankType.replace("_", " ")}`,
      to: `${brainLink(m.brainId)}?tab=memory`,
      icon: Brain,
    }));
    const pageItems: CmdItem[] = hits.map((h) => ({
      id: `page:${h.brainId}:${h.id}`,
      group: "pages",
      label: h.title,
      meta: h.brainId,
      to: pageLink(h.brainId, h.id),
      icon: FileText,
    }));
    return [...filtered, ...memItems, ...pageItems].slice(0, 20);
  }, [query, brains, hits, memHits, t]);

  useEffect(() => {
    setIdx(0);
  }, [query]);

  if (showHelp) {
    return (
      <div
        className="cmd-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        data-testid="shortcuts-modal"
        onKeyDown={(e) => {
          if (e.key === "Escape") setShowHelp(false);
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) setShowHelp(false);
        }}
      >
        <div className="cmd-modal" style={{ padding: 20 }}>
          <div className="row" style={{ justifyContent: "space-between", marginBottom: 12 }}>
            <h3 style={{ margin: 0, display: "flex", alignItems: "center", gap: 8 }}>
              <Keyboard size={18} aria-hidden /> Keyboard shortcuts
            </h3>
            <button type="button" className="btn ghost sm" onClick={() => setShowHelp(false)}>
              Close
            </button>
          </div>
          <div className="kbd-sheet-grid">
            {SHORTCUTS.map((s) => (
              <div key={s.keys} className="kbd-sheet-row">
                <span>{s.desc}</span>
                <kbd className="kbd-hint">{s.keys}</kbd>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (!open) return null;

  const choose = (item: CmdItem) => {
    setOpen(false);
    nav(item.to);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIdx((i) => (items.length ? (i + 1) % items.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIdx((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
    } else if (e.key === "Enter" && items[idx]) {
      e.preventDefault();
      choose(items[idx]);
    }
  };

  return (
    <div
      className="cmd-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t("ent.cmd.title")}
      data-testid="command-palette"
      onKeyDown={onKeyDown}
      onClick={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div className="cmd-modal">
        <div className="cmd-input-row">
          <Search size={17} aria-hidden />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("ent.cmd.placeholder")}
            aria-label={t("ent.cmd.title")}
          />
          <kbd className="kbd-hint">ESC</kbd>
        </div>
        <div className="cmd-list" role="listbox">
          {items.length ? (
            items.map((it, i) => {
              const Icon = it.icon;
              return (
                <button
                  key={it.id}
                  type="button"
                  role="option"
                  aria-selected={i === idx}
                  className={`cmd-item${i === idx ? " active" : ""}`}
                  onMouseEnter={() => setIdx(i)}
                  onClick={() => choose(it)}
                >
                  <Icon size={15} aria-hidden />
                  <span className="cmd-label">{it.label}</span>
                  {it.meta ? <span className="cmd-meta">{it.meta}</span> : null}
                </button>
              );
            })
          ) : (
            <p className="cmd-empty">{t("ent.cmd.empty")}</p>
          )}
        </div>
      </div>
    </div>
  );
}
