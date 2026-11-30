"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DEFAULT_SETTINGS, parseSettings, themeOf, type OfficerSettings, type SettingsUpdate } from "@/lib/settings";

/** How long changes saved `together` wait for more before they are sent, in one save (#128). */
export const SAVE_TOGETHER_MS = 800;

/** The officer's settings (#123) and how a screen changes them. */
export type SettingsControl = {
  settings: OfficerSettings;
  /**
   * Applies the changes at once and saves them for the officer: true once saved, false if plg-api couldn't.
   * `together` (#128: the sidebar's folds): saved with the other such changes made until SAVE_TOGETHER_MS passes
   * without one, in one request; sent at once if the page is hidden or the officer signs out meanwhile.
   */
  save(changes: SettingsUpdate, options?: { together?: boolean }): Promise<boolean>;
  /** At sign-out: waits for the settings requests in flight (so none rewrites the cookie copy once it is cleared),
   * then puts this page back to the defaults (the sign-in page follows the OS, in Orange). */
  forget(): Promise<void>;
};

const SettingsContext = createContext<SettingsControl>({
  settings: DEFAULT_SETTINGS,
  save: async () => false,
  forget: async () => {},
});

export function useSettings(): SettingsControl {
  return useContext(SettingsContext);
}

/** Light or Dark on <html data-theme> (System removes it, so CSS follows the OS again), and the colour scheme on
 * <html data-color-scheme> (#125), as the root layout renders them. */
function applyAppearance(settings: OfficerSettings): void {
  const root = document.documentElement;
  const theme = themeOf(settings);
  if (theme) root.dataset.theme = theme;
  else delete root.dataset.theme;
  root.dataset.colorScheme = settings.color_scheme;
}

/** The signed-in officer's settings for the app shell and its screens (the (shell) layout wraps AppShell in it). */
export function SettingsRoot({ initial, children }: { initial: OfficerSettings; children: ReactNode }) {
  return <SettingsContext.Provider value={useOfficerSettings(initial)}>{children}</SettingsContext.Provider>;
}

/**
 * First the settings the server rendered with (the cookie copy), then, once the background check on page load
 * returns, those plg-api holds (changed in another browser, perhaps). plg-api unreachable: the cookie copy stays.
 * Requests go one after another (the check, then each save), so the last save made is the last one saved, and the
 * cookie copy each rewrites lands in that order too.
 */
function useOfficerSettings(initial: OfficerSettings): SettingsControl {
  const [settings, setSettings] = useState(initial);
  /** A save made since the page loaded: the officer's choice here wins over the background check's reply. */
  const changed = useRef(false);
  /** The last settings request: each waits for the one before. */
  const requests = useRef<Promise<unknown>>(Promise.resolve());
  /** Changes saved `together`, waiting for more; null when none waits. */
  const waiting = useRef<Waiting | null>(null);

  useEffect(() => {
    let current = true;
    requests.current = requests.current.then(() =>
      fetch("/api/settings")
        .then(async (response) => {
          if (!response.ok) return;
          const saved = parseSettings(await response.json());
          if (current && !changed.current) setSettings(saved);
        })
        .catch(() => {}),
    );
    return () => {
      current = false;
    };
  }, []);

  useEffect(() => applyAppearance(settings), [settings]);

  /** Sends a save after the requests before it. */
  const send = useCallback((changes: SettingsUpdate) => {
    const saved = requests.current.then(() => patch(changes));
    requests.current = saved;
    return saved;
  }, []);

  /**
   * Sends the changes waiting to be saved together now, if any. As the page goes away (`leaving`) they go at once and
   * outlive it (keepalive), rather than wait for a request still running, which the page may not see finish.
   */
  const flush = useCallback(
    (leaving = false) => {
      const batch = waiting.current;
      if (!batch) return;
      waiting.current = null;
      clearTimeout(batch.timer);
      void (leaving ? patch(batch.changes, { keepalive: true }) : send(batch.changes)).then(batch.settle);
    },
    [send],
  );

  // Hidden (another tab, the window closing, a reload) or gone: what waits is saved now.
  useEffect(() => {
    const leave = () => flush(true);
    const onVisibility = () => document.visibilityState === "hidden" && leave();
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", onVisibility);
      leave();
    };
  }, [flush]);

  const save = useCallback(
    (changes: SettingsUpdate, { together = false } = {}) => {
      changed.current = true;
      const named = Object.fromEntries(Object.entries(changes).filter(([, value]) => value != null));
      setSettings((now) => ({ ...now, ...named }));
      if (!together) return send(changes);
      const batch = (waiting.current ??= waitingBatch());
      batch.changes = { ...batch.changes, ...changes };
      clearTimeout(batch.timer);
      batch.timer = setTimeout(() => flush(), SAVE_TOGETHER_MS);
      return batch.saved;
    },
    [send, flush],
  );

  const forget = useCallback(async () => {
    changed.current = true; // a reply still to come changes nothing
    flush();
    await requests.current;
    setSettings(DEFAULT_SETTINGS);
  }, [flush]);

  return useMemo(() => ({ settings, save, forget }), [settings, save, forget]);
}

/** Changes saved together (#128), waiting for more until `timer` fires; `saved` settles once they are sent and answered. */
type Waiting = {
  changes: SettingsUpdate;
  timer?: ReturnType<typeof setTimeout>;
  saved: Promise<boolean>;
  settle(saved: boolean): void;
};

function waitingBatch(): Waiting {
  let settle: (saved: boolean) => void = () => {};
  const saved = new Promise<boolean>((resolve) => (settle = resolve));
  return { changes: {}, saved, settle };
}

/** One settings save: true once plg-api has saved it. */
function patch(changes: SettingsUpdate, { keepalive = false } = {}): Promise<boolean> {
  return fetch("/api/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(changes),
    keepalive,
  }).then(
    (response) => response.ok,
    () => false,
  );
}
