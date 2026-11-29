"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DEFAULT_SETTINGS, parseSettings, themeOf, type OfficerSettings, type SettingsUpdate } from "@/lib/settings";

/** The officer's settings (#123) and how a screen changes them. */
export type SettingsControl = {
  settings: OfficerSettings;
  /** Applies the changes at once and saves them for the officer: true once saved, false if plg-api couldn't. */
  save(changes: SettingsUpdate): Promise<boolean>;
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

  const save = useCallback((changes: SettingsUpdate) => {
    changed.current = true;
    const named = Object.fromEntries(Object.entries(changes).filter(([, value]) => value != null));
    setSettings((now) => ({ ...now, ...named }));
    const saved = requests.current.then(() =>
      fetch("/api/settings", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(changes),
      }).then(
        (response) => response.ok,
        () => false,
      ),
    );
    requests.current = saved;
    return saved;
  }, []);

  const forget = useCallback(async () => {
    changed.current = true; // a reply still to come changes nothing
    await requests.current;
    setSettings(DEFAULT_SETTINGS);
  }, []);

  return useMemo(() => ({ settings, save, forget }), [settings, save, forget]);
}
