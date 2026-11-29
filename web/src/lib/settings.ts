/**
 * The officer's own settings (#123), saved per officer in plg-api so they follow them to any browser. A copy lives in
 * the httpOnly `plg_settings` cookie (written only by the BFF: at sign-in, after each save and by the background
 * check), so the server renders the first byte with them (no flash, no inline script).
 */
import { z } from "zod";
import type { components } from "@/lib/api/schema";

export type OfficerSettings = components["schemas"]["OfficerSettings"];
/** The settings a save changes; one left out keeps its saved value. */
export type SettingsUpdate = components["schemas"]["SettingsUpdate"];
export type ThemeChoice = OfficerSettings["theme"];

export const SETTINGS_COOKIE = "plg_settings";

export const DEFAULT_SETTINGS: OfficerSettings = { theme: "system" };

/** The theme choices, in the order Settings offers them. */
export const THEMES = ["light", "dark", "system"] as const satisfies readonly ThemeChoice[];

/** Each setting falls back to its default on its own, so one bad value never loses the rest. */
const settingsSchema = z
  .object({ theme: z.enum(THEMES).catch(DEFAULT_SETTINGS.theme) })
  .catch(DEFAULT_SETTINGS);

export function parseSettings(value: unknown): OfficerSettings {
  return settingsSchema.parse(value);
}

/** The cookie copy's settings; the defaults without one (or an unreadable one). */
export function settingsFromCookie(value: string | undefined): OfficerSettings {
  if (!value) return DEFAULT_SETTINGS;
  try {
    return parseSettings(JSON.parse(value));
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/** The theme set on <html data-theme>; undefined (System) lets CSS follow the OS. */
export function themeOf(settings: OfficerSettings): "light" | "dark" | undefined {
  return settings.theme === "system" ? undefined : settings.theme;
}
