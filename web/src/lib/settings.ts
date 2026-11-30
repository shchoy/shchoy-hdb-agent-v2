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
/** The Ask conversation's text size (#124), in % of the normal size. */
export type ChatTextSize = OfficerSettings["chat_text_size"];
export type ChatFont = OfficerSettings["chat_font"];
/** The app's colour scheme (#125): its primary colour, in Light and Dark alike. */
export type ColorScheme = OfficerSettings["color_scheme"];
/** The sidebar on a desktop (#126): shown beside the screen, or hidden to give the screen the full width. */
export type SidebarChoice = OfficerSettings["sidebar"];
/** A sidebar section that folds from its heading: Workspace (#129), Pinned, Groups or Recent conversations (#128). */
export type SidebarSection = OfficerSettings["folded_sections"][number];

export const SETTINGS_COOKIE = "plg_settings";

export const DEFAULT_SETTINGS: OfficerSettings = {
  theme: "system",
  chat_text_size: 100,
  chat_font: "hanken",
  color_scheme: "orange",
  sidebar: "shown",
  sidebar_width: 17,
  folded_sections: [],
  folded_groups: [],
};

/** The theme choices, in the order Settings offers them. */
export const THEMES = ["light", "dark", "system"] as const satisfies readonly ThemeChoice[];

/** The conversation's text sizes, smallest first: Smaller and Larger step through them (#124). */
export const CHAT_TEXT_SIZES = [87.5, 100, 112.5, 125, 150] as const satisfies readonly ChatTextSize[];

/** The conversation's fonts, in the order Settings offers them: the app's own, then the device's (#124). */
export const CHAT_FONTS = ["hanken", "system", "serif", "rounded", "mono"] as const satisfies readonly ChatFont[];

/** The colour schemes, in the order Settings offers them: Orange, the default, first (#125). */
export const COLOR_SCHEMES = ["orange", "teal", "blue", "violet", "graphite"] as const satisfies readonly ColorScheme[];

/** The sidebar choices (#126), set by Hide menu / Show menu (or Ctrl/⌘B), not on Settings. */
export const SIDEBAR_CHOICES = ["shown", "hidden"] as const satisfies readonly SidebarChoice[];

/** The sidebar's width on a desktop (#127), in rem: its edge is dragged (or stepped) between the limits, by quarter rems. */
export const SIDEBAR_WIDTH = { min: 14, max: 28, default: DEFAULT_SETTINGS.sidebar_width, quantum: 0.25 } as const;

/** The sidebar's sections that fold from their headings, top to bottom (#128; Workspace, #129). */
export const SIDEBAR_SECTIONS = ["workspace", "pinned", "groups", "recent"] as const satisfies readonly SidebarSection[];

/** The most conversation groups kept folded (#128), as plg-api allows: the cookie copy must fit in a cookie. */
export const FOLDED_GROUPS_MAX = 50;

/** `rem` as a width the sidebar can take: within the limits, to the nearest quarter rem. */
export function clampSidebarWidth(rem: number): number {
  const quarters = Math.round(rem / SIDEBAR_WIDTH.quantum) * SIDEBAR_WIDTH.quantum;
  return Math.min(Math.max(quarters, SIDEBAR_WIDTH.min), SIDEBAR_WIDTH.max);
}

/** The size a step Smaller (-1) or Larger (+1) from `size` leads to; `size` itself at that end. */
export function stepChatTextSize(size: ChatTextSize, step: -1 | 1): ChatTextSize {
  const at = CHAT_TEXT_SIZES.indexOf(size);
  return CHAT_TEXT_SIZES[Math.min(Math.max(at + step, 0), CHAT_TEXT_SIZES.length - 1)];
}

/** Each setting falls back to its default on its own, so one bad value never loses the rest. */
const settingsSchema = z
  .object({
    theme: z.enum(THEMES).catch(DEFAULT_SETTINGS.theme),
    chat_text_size: z.literal(CHAT_TEXT_SIZES).catch(DEFAULT_SETTINGS.chat_text_size),
    chat_font: z.enum(CHAT_FONTS).catch(DEFAULT_SETTINGS.chat_font),
    color_scheme: z.enum(COLOR_SCHEMES).catch(DEFAULT_SETTINGS.color_scheme),
    sidebar: z.enum(SIDEBAR_CHOICES).catch(DEFAULT_SETTINGS.sidebar),
    sidebar_width: z
      .number()
      .refine((w) => clampSidebarWidth(w) === w)
      .catch(DEFAULT_SETTINGS.sidebar_width),
    folded_sections: z.array(z.enum(SIDEBAR_SECTIONS)).catch(DEFAULT_SETTINGS.folded_sections),
    folded_groups: z.array(z.string()).max(FOLDED_GROUPS_MAX).catch(DEFAULT_SETTINGS.folded_groups),
  })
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

/**
 * The attributes that size and set a region's text in the officer's conversation choice (#124): globals.css re-scales
 * the type tokens inside it (data-chat-size) and swaps its sans font (data-chat-font). The Ask screen's root and the
 * Settings preview carry both; Settings' font names carry data-chat-font alone, each shown in its own font.
 */
export function chatTextAttributes(settings: OfficerSettings) {
  return { "data-chat-size": String(settings.chat_text_size), "data-chat-font": settings.chat_font };
}
