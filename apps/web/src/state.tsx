import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ApiError, api } from "./api";
import { I18nProvider, initialLang, isLang, type Lang, storeLang } from "./i18n";
import { swrClear } from "./lib/swr";
import { applyTheme, readTheme, storeTheme, type Theme } from "./lib/theme";
import type { Me } from "./types";

export interface ToastOptions {
  undo?: () => void | Promise<void>;
  undoLabel?: string;
}

export interface ToastState {
  id: number;
  message: string;
  undo?: () => void | Promise<void>;
  undoLabel?: string;
}

interface AppState {
  me: Me | null;
  meLoading: boolean;
  meError: string | null;
  meStatus: number | null;
  meSignedInAs: string | null;
  /** Bumps when the signed-in session refreshes, so views refetch cleanly. */
  epoch: number;
  refreshSession: () => void;
  theme: Theme;
  setTheme: (t: Theme) => void;
  toast: string | null;
  toastState: ToastState | null;
  dismissToast: () => void;
  say: (msg: string, opts?: ToastOptions) => void;
}

const Ctx = createContext<AppState | null>(null);

const ME_SESSION_KEY = "sec_me_v1";

function readWarmMe(): Me | null {
  if (typeof sessionStorage === "undefined" || import.meta.env.MODE === "test") return null;
  try {
    const raw = sessionStorage.getItem(ME_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at?: number; data?: Me };
    if (!parsed?.data || typeof parsed.at !== "number") return null;
    if (Date.now() - parsed.at > 5 * 60_000) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

function writeWarmMe(m: Me | null): void {
  if (typeof sessionStorage === "undefined" || import.meta.env.MODE === "test") return;
  try {
    if (m) sessionStorage.setItem(ME_SESSION_KEY, JSON.stringify({ at: Date.now(), data: m }));
    else sessionStorage.removeItem(ME_SESSION_KEY);
  } catch {
    // ignore
  }
}

export function AppProvider({ children }: { children: ReactNode }) {
  const initialMe = useRef<Me | null>(readWarmMe());
  const [me, setMe] = useState<Me | null>(initialMe.current);
  const [meLoading, setMeLoading] = useState(initialMe.current === null);
  const [meError, setMeError] = useState<string | null>(null);
  const [meStatus, setMeStatus] = useState<number | null>(null);
  const [meSignedInAs, setMeSignedInAs] = useState<string | null>(null);
  const [epoch, setEpoch] = useState(0);
  const [theme, setThemeState] = useState<Theme>(readTheme);
  const [toastState, setToastState] = useState<ToastState | null>(null);
  const toastSeq = useRef(0);
  const [lang, setLangState] = useState<Lang>(initialLang);
  // True once the person has picked a language by hand, so a late preference never overrides it.
  const chosen = useRef(false);

  useEffect(() => {
    let live = true;
    if (!me) setMeLoading(true);
    api.me().then(
      (m) => {
        if (!live) return;
        writeWarmMe(m);
        setMe(m);
        setMeLoading(false);
        setMeError(null);
        setMeStatus(null);
        setMeSignedInAs(null);
        // Preferences follow the person across devices. Failing to read them changes nothing.
        api.prefs().then(
          (p) => {
            if (!live) return;
            if (isLang(p.lang) && !chosen.current) {
              setLangState(p.lang);
              storeLang(p.lang);
            }
          },
          () => {},
        );
      },
      (e: unknown) => {
        if (!live) return;
        writeWarmMe(null);
        swrClear();
        setMe(null);
        setMeLoading(false);
        if (e instanceof ApiError) {
          setMeStatus(e.status);
          setMeError(e.reason || e.message);
          setMeSignedInAs(typeof e.body.signedInAs === "string" ? e.body.signedInAs : null);
        } else {
          setMeStatus(null);
          setMeSignedInAs(null);
          setMeError(e instanceof Error ? e.message : "Could not load your profile.");
        }
      },
    );
    return () => {
      live = false;
    };
  }, [epoch]);

  useEffect(() => {
    if (!toastState) return;
    const t = window.setTimeout(() => setToastState(null), 6000);
    return () => window.clearTimeout(t);
  }, [toastState]);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  useEffect(() => {
    applyTheme(theme);
    if (theme !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const on = () => applyTheme("system");
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [theme]);

  const setTheme = useCallback((t: Theme) => {
    storeTheme(t);
    setThemeState(t);
  }, []);

  const refreshSession = useCallback(() => {
    writeWarmMe(null);
    swrClear();
    setMeError(null);
    setEpoch((e) => e + 1);
  }, []);

  const say = useCallback((msg: string, opts?: ToastOptions) => {
    toastSeq.current += 1;
    setToastState({
      id: toastSeq.current,
      message: msg,
      ...(opts?.undo ? { undo: opts.undo } : {}),
      ...(opts?.undoLabel ? { undoLabel: opts.undoLabel } : {}),
    });
  }, []);

  const dismissToast = useCallback(() => setToastState(null), []);

  const setLang = useCallback((l: Lang) => {
    chosen.current = true;
    setLangState(l);
    storeLang(l);
    api.savePrefs({ lang: l }).catch(() => {});
  }, []);

  const value = useMemo<AppState>(
    () => ({
      me,
      meLoading,
      meError,
      meStatus,
      meSignedInAs,
      epoch,
      refreshSession,
      theme,
      setTheme,
      toast: toastState?.message ?? null,
      toastState,
      dismissToast,
      say,
    }),
    [
      me,
      meLoading,
      meError,
      meStatus,
      meSignedInAs,
      epoch,
      refreshSession,
      theme,
      setTheme,
      toastState,
      dismissToast,
      say,
    ],
  );
  return (
    <Ctx.Provider value={value}>
      <I18nProvider lang={lang} setLang={setLang}>
        {children}
      </I18nProvider>
    </Ctx.Provider>
  );
}

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp outside AppProvider");
  return v;
}
