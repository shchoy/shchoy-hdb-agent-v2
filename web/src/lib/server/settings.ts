import "server-only";
import { cookies } from "next/headers";
import type { NextResponse } from "next/server";
import { COOKIE_OPTIONS } from "@/lib/server/session";
import { parseSettings, SETTINGS_COOKIE, settingsFromCookie, type OfficerSettings } from "@/lib/settings";

/** The per-browser theme cookie before #123: no longer read, and deleted whenever the settings cookie is written. */
const RETIRED_THEME_COOKIE = "plg_theme";

/** The officer's settings for a server component: the cookie copy (the defaults without one). */
export async function currentSettings(): Promise<OfficerSettings> {
  return settingsFromCookie((await cookies()).get(SETTINGS_COOKIE)?.value);
}

/** Rewrites the cookie copy with the settings plg-api holds. Lasts as long as the session cookie. */
export function setSettingsCookie(response: NextResponse, settings: unknown): void {
  response.cookies.set(SETTINGS_COOKIE, JSON.stringify(parseSettings(settings)), COOKIE_OPTIONS);
  response.cookies.delete(RETIRED_THEME_COOKIE);
}

/** At sign-out (or a sign-in whose settings couldn't be read): back to the defaults. */
export function clearSettingsCookie(response: NextResponse): void {
  response.cookies.set(SETTINGS_COOKIE, "", { ...COOKIE_OPTIONS, maxAge: 0 });
  response.cookies.delete(RETIRED_THEME_COOKIE);
}
