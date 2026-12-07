import { LogOut, Menu, PanelLeftOpen, RefreshCw, Search, ShieldAlert, Undo2 } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Link, Outlet, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { AgentButton, AgentHostProvider, AgentPanelSlot } from "../agent/host";
import { api } from "../api";
import { useI18n } from "../i18n";
import { displayName, initialsOf } from "../lib/people";
import { readCollapsed, storeCollapsed } from "../lib/theme";
import { useApp } from "../state";
import { ElevationBanner } from "../views/admin";
import { CommandPalette } from "./CommandPalette";
import { ErrorBoundary, OfflineBanner } from "./ErrorBoundary";
import { Sidebar } from "./Sidebar";
import { Skeleton } from "./ui";

/** The wide search bar of the reference: one field and a Search button. It opens the search page. */
function SearchBar() {
  const { t } = useI18n();
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const loc = useLocation();
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState(loc.pathname === "/search" ? (sp.get("q") ?? "") : "");
  const go = (e: FormEvent) => {
    e.preventDefault();
    const term = q.trim();
    if (term) nav(`/search?q=${encodeURIComponent(term)}`);
  };
  return (
    <form className="searchbar" role="search" onSubmit={go}>
      <div className="sfield">
        <Search size={15} aria-hidden />
        <input
          ref={input}
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label={t("v4.search.label")}
          placeholder={t("v4.search.ph")}
        />
      </div>
      <button type="submit" className="btn soft">
        {t("v4.search.go")}
      </button>
    </form>
  );
}

/** Calm, zero-cascade Access Gate shown when /v1/me returns 403, 401, or an outage. */
function AccessGate({
  status,
  message,
  signedInAs,
  onRetry,
}: {
  status: number | null;
  message: string;
  signedInAs: string | null;
  onRetry: () => void;
}) {
  const [switching, setSwitching] = useState(false);
  const isForbidden = status === 403;
  const isUnauth = status === 401;
  const heading = isForbidden
    ? "Access is restricted to invited users"
    : isUnauth
      ? "Sign in required"
      : "Workspace temporarily unavailable";

  const switchAccount = async () => {
    setSwitching(true);
    await api.logout().catch(() => {});
    window.location.assign("/cdn-cgi/access/logout");
  };

  return (
    <div className="gate-wrap" data-testid="access-gate" role="main">
      <div className="gate-card">
        <div className="gate-icon" aria-hidden>
          <ShieldAlert size={24} />
        </div>
        <h1 className="gate-title">{heading}</h1>
        <p className="gate-copy">
          {isForbidden
            ? "This private Secondary Enterprise Brain deployment is restricted to explicitly invited email addresses."
            : message}
        </p>
        {signedInAs ? (
          <div className="gate-identity" data-testid="gate-signed-in-as">
            <span className="muted small">Signed in via Cloudflare Access as</span>
            <code>{signedInAs}</code>
          </div>
        ) : null}
        {isForbidden ? (
          <p className="muted small gate-hint">
            Sign out to switch to an invited email address, or share the email above with the
            workspace owner to add it to the allowlist.
          </p>
        ) : null}
        <div className="gate-actions">
          <button type="button" className="btn primary" onClick={onRetry}>
            <RefreshCw size={14} aria-hidden /> Retry
          </button>
          {isForbidden || isUnauth ? (
            <button type="button" className="btn soft" disabled={switching} onClick={switchAccount}>
              <LogOut size={14} aria-hidden />{" "}
              {switching ? "Signing out..." : "Sign out & switch account"}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function Shell() {
  const {
    me,
    meLoading,
    meError,
    meStatus,
    meSignedInAs,
    refreshSession,
    toastState,
    dismissToast,
  } = useApp();
  const { t } = useI18n();
  const loc = useLocation();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [undoBusy, setUndoBusy] = useState(false);
  const name = displayName(me);

  useEffect(() => {
    setPhoneOpen(false);
    document.getElementById("main")?.scrollTo?.({ top: 0 });
  }, [loc.pathname]);

  const toggle = () => {
    // On a phone the sidebar is a sheet, so the button opens and closes the sheet.
    if (window.matchMedia("(max-width: 900px)").matches) {
      setPhoneOpen((v) => !v);
      return;
    }
    setCollapsed((v) => {
      storeCollapsed(!v);
      return !v;
    });
  };

  const runUndo = async () => {
    if (!toastState?.undo || undoBusy) return;
    setUndoBusy(true);
    try {
      await toastState.undo();
    } finally {
      setUndoBusy(false);
      dismissToast();
    }
  };

  // Hold mounting authenticated views until /v1/me settles so 403/401 never cascades across 7+ widgets.
  if (meLoading && !me && !meError) {
    return (
      <div className="gate-wrap" data-testid="session-loading" role="status" aria-live="polite">
        <div className="gate-card gate-loading">
          <Skeleton n={3} />
        </div>
      </div>
    );
  }

  if (meError && !me) {
    return (
      <AccessGate
        status={meStatus}
        message={meError}
        signedInAs={meSignedInAs}
        onRetry={refreshSession}
      />
    );
  }

  return (
    <AgentHostProvider>
      <div className={`v4app${collapsed ? " collapsed" : ""}${phoneOpen ? " phone-open" : ""}`}>
        <a className="skip-link" href="#main">
          {t("shell.skip")}
        </a>
        <Sidebar onClose={() => setPhoneOpen(false)} onToggle={toggle} />
        {phoneOpen ? (
          <button
            type="button"
            className="side-backdrop"
            aria-label={t("v4.sidebar.collapse")}
            onClick={() => setPhoneOpen(false)}
          />
        ) : null}
        <div className="vstage">
          <OfflineBanner />
          <ElevationBanner />
          <header className="topbar">
            <button
              type="button"
              className="icon-btn open-side"
              aria-label={t("v4.sidebar.expand")}
              aria-expanded={!collapsed || phoneOpen}
              onClick={toggle}
            >
              <PanelLeftOpen size={18} className="ic-wide" aria-hidden />
              <Menu size={18} className="ic-phone" aria-hidden />
            </button>
            <SearchBar />
            <span className="sp" />
            <AgentButton />
            <Link to="/settings" className="whoami">
              <span className="wname">{name || t("shell.unknown")}</span>
              <span className="avatar" aria-hidden>
                {initialsOf(name)}
              </span>
            </Link>
          </header>
          <main className="main" id="main" tabIndex={-1}>
            <ErrorBoundary key={loc.pathname}>
              <Outlet />
            </ErrorBoundary>
          </main>
        </div>
        {toastState ? (
          <div
            key={toastState.id}
            className={`toast${toastState.undo ? " undo-toast" : ""}`}
            role="status"
            aria-live="polite"
          >
            <span className="undo-toast-msg">{toastState.message}</span>
            {toastState.undo ? (
              <>
                <button
                  type="button"
                  className="undo-toast-btn"
                  disabled={undoBusy}
                  onClick={runUndo}
                >
                  <Undo2 size={13} aria-hidden /> {toastState.undoLabel ?? "Undo"}
                </button>
                <span className="undo-toast-bar" aria-hidden />
              </>
            ) : null}
          </div>
        ) : null}
        <AgentPanelSlot />
        <CommandPalette />
      </div>
    </AgentHostProvider>
  );
}
