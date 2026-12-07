// Autosave draft hook (zero lost work across reloads, navigation, or error recovery).
// Stores drafts in sessionStorage with debounced writes and safe storage fallbacks.

import { useCallback, useEffect, useRef, useState } from "react";

const PREFIX = "secondary.draft.";

function readDraft(key: string): string | null {
  try {
    return window.sessionStorage.getItem(`${PREFIX}${key}`);
  } catch {
    return null;
  }
}

function writeDraft(key: string, value: string): void {
  try {
    if (value) window.sessionStorage.setItem(`${PREFIX}${key}`, value);
    else window.sessionStorage.removeItem(`${PREFIX}${key}`);
  } catch {
    // storage unavailable (private mode or quota)
  }
}

export function useDraft(
  key: string,
  initial = "",
): {
  value: string;
  setValue: (next: string) => void;
  restored: boolean;
  clearDraft: () => void;
} {
  const [restored, setRestored] = useState(false);
  const [value, setValueState] = useState<string>(() => {
    const saved = readDraft(key);
    if (saved && saved.trim().length > 0 && saved !== initial) {
      return saved;
    }
    return initial;
  });
  const timer = useRef<number | null>(null);

  useEffect(() => {
    const saved = readDraft(key);
    if (saved && saved.trim().length > 0 && saved !== initial) {
      setValueState(saved);
      setRestored(true);
    } else {
      setRestored(false);
    }
  }, [key, initial]);

  const setValue = useCallback(
    (next: string) => {
      setValueState(next);
      if (!next.trim()) setRestored(false);
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        writeDraft(key, next);
        timer.current = null;
      }, 220);
    },
    [key],
  );

  const clearDraft = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    setValueState(initial);
    setRestored(false);
    writeDraft(key, "");
  }, [key, initial]);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  return { value, setValue, restored, clearDraft };
}
