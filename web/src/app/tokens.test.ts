// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHAT_FONTS, CHAT_TEXT_SIZES, COLOR_SCHEMES, DEFAULT_SETTINGS, type ColorScheme } from "@/lib/settings";

/**
 * The design tokens' contract (globals.css): every colour role has a light and a dark value (`light-dark()`), and in
 * every colour scheme (#125), in both themes, every text colour reads at WCAG AA (4.5:1) on every background role,
 * and borders/focus at 3:1.
 */
const CSS = readFileSync(new URL("./globals.css", import.meta.url), "utf8");

/** The custom properties a rule declares; that of the first rule with exactly this selector. */
function declared(selector: RegExp): Map<string, string> {
  const block = new RegExp(`(?:^|\\n)${selector.source}\\s*\\{([\\s\\S]*?)\\}`).exec(CSS)?.[1] ?? "";
  const tokens = new Map<string, string>();
  for (const [, name, value] of block
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    tokens.set(name, value.trim());
  }
  return tokens;
}

const TOKENS = declared(/:root/);

/** The roles a colour scheme sets (#125): the primary colour as fill, as text and lines, its tints, and focus. */
const SCHEME_ROLES = [
  "--color-primary",
  "--color-primary-hover",
  "--color-primary-fill",
  "--color-primary-fill-hover",
  "--color-on-primary",
  "--color-primary-tint",
  "--color-primary-tint-strong",
  "--color-focus",
];

/** A scheme's rule; the default one (Orange) also applies to :root, so an officer with no choice sees it. */
function schemeRule(scheme: ColorScheme): Map<string, string> {
  const attribute = `\\[data-color-scheme="${scheme}"\\]`;
  return declared(new RegExp(scheme === DEFAULT_SETTINGS.color_scheme ? `:root,\\s*${attribute}` : attribute));
}

const SCHEMES = new Map(COLOR_SCHEMES.map((scheme) => [scheme, schemeRule(scheme)]));
const ROLES = [...new Set([...TOKENS.keys(), ...SCHEME_ROLES])].filter((name) => name.startsWith("--color-"));

/** A colour role's value in one scheme and theme, with palette var()s resolved. */
function colour(role: string, theme: "light" | "dark", scheme: ColorScheme = DEFAULT_SETTINGS.color_scheme): string {
  const tokens = SCHEMES.get(scheme);
  const lookup = (name: string) => tokens?.get(name) ?? TOKENS.get(name);
  let value = lookup(`--color-${role}`);
  if (value === undefined) throw new Error(`No --color-${role}`);
  const pair = /^light-dark\((.+)\)$/.exec(value);
  if (pair) {
    const [light, dark] = splitTopLevel(pair[1]);
    value = theme === "light" ? light : dark;
  }
  for (let ref = /^var\((--[\w-]+)\)$/.exec(value); ref; ref = /^var\((--[\w-]+)\)$/.exec(value)) {
    value = lookup(ref[1]) ?? "";
  }
  return value.toLowerCase();
}

function splitTopLevel(args: string): string[] {
  let depth = 0;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "(") depth++;
    else if (args[i] === ")") depth--;
    else if (args[i] === "," && depth === 0) return [args.slice(0, i).trim(), args.slice(i + 1).trim()];
  }
  throw new Error(`Not a pair: ${args}`);
}

function luminance(hex: string): number {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) throw new Error(`Not a hex colour: ${hex}`);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(match[1].slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT = ["text", "text-muted", "primary", "primary-hover", "danger", "danger-strong", "success", "warning-text"];
const BACKGROUNDS = [
  "bg",
  "surface",
  "surface-raised",
  "primary-tint",
  "primary-tint-strong",
  "danger-bg",
  "success-bg",
  "warning-bg",
  "highlight",
];
const ON = [
  ["on-primary", "primary-fill"],
  ["on-primary", "primary-fill-hover"],
  ["on-danger", "danger"],
  ["on-danger", "danger-strong"],
];
const NON_TEXT = [
  ["border-strong", "bg"],
  ["border-strong", "surface"],
  ["focus", "bg"],
  ["focus", "surface"],
  ["focus", "surface-raised"],
  ["focus", "primary-tint"], // the current item, a picked row
  ["focus", "primary-tint-strong"],
];

describe("Design tokens", () => {
  it("give every colour role a light and a dark value", () => {
    expect(ROLES.length).toBeGreaterThan(20);
    const single = ROLES.filter((role) => !TOKENS.get(role)?.startsWith("light-dark("));
    expect(single).toEqual(SCHEME_ROLES); // set by each scheme instead
    for (const [scheme, tokens] of SCHEMES) {
      expect(SCHEME_ROLES.filter((role) => !tokens.get(role)?.startsWith("light-dark(")), scheme).toEqual([]);
    }
  });

  for (const scheme of COLOR_SCHEMES) {
    for (const theme of ["light", "dark"] as const) {
      it(`meet AA contrast in the ${scheme} scheme, ${theme} theme`, () => {
        const failing: string[] = [];
        const check = (fg: string, bg: string, min: number) => {
          const ratio = contrast(colour(fg, theme, scheme), colour(bg, theme, scheme));
          if (ratio < min) failing.push(`${fg} on ${bg}: ${ratio.toFixed(2)}`);
        };
        for (const fg of TEXT) for (const bg of BACKGROUNDS) check(fg, bg, 4.5);
        for (const [fg, bg] of ON) check(fg, bg, 4.5);
        for (const [fg, bg] of NON_TEXT) check(fg, bg, 3);
        expect(failing).toEqual([]);
      });
    }
  }

  it("follow the OS unless the officer chose a theme", () => {
    expect(CSS).toMatch(/:root\s*\{[^}]*color-scheme:\s*light dark/);
    expect(CSS).toMatch(/:root\[data-theme="light"\]\s*\{\s*color-scheme:\s*light;/);
    expect(CSS).toMatch(/:root\[data-theme="dark"\]\s*\{\s*color-scheme:\s*dark;/);
  });
});

/**
 * The Ask conversation's text (#124): each size and font Settings offers has its rule, or choosing it would change
 * nothing. Its sizes scale the shared type scale; its fonts replace the sans font with a system stack (nothing to
 * download), never the monospace one code and SQL use.
 */
describe("Conversation text tokens (#124)", () => {
  const escape = (text: string) => text.replace(/[.[\]"]/g, "\\$&");
  const rule = (selector: string) => declared(new RegExp(escape(selector)));

  it("scale the type sizes by every text size offered, and only inside the conversation", () => {
    for (const size of CHAT_TEXT_SIZES) {
      expect(rule(`[data-chat-size="${size}"]`).get("--text-scale"), `${size}%`).toBe(String(size / 100));
    }
    const sizes = declared(/:root,\s*\[data-chat-size\]/);
    expect([...sizes.keys()]).toEqual(["--text-xs", "--text-sm", "--text-base", "--text-lg", "--text-xl", "--text-2xl", "--text-3xl"]);
    for (const value of sizes.values()) expect(value).toMatch(/^calc\([\d.]+rem \* var\(--text-scale, 1\)\)$/);
    expect(TOKENS.has("--text-scale")).toBe(false);
    expect(TOKENS.get("--text-sidebar")).toBe("0.8125rem"); // the sidebar never scales
  });

  it("swap the sans font for a system stack for every other font offered; monospace stays", () => {
    for (const font of CHAT_FONTS.filter((f) => f !== DEFAULT_SETTINGS.chat_font)) {
      const swapped = rule(`[data-chat-font="${font}"]`);
      expect([...swapped.keys()], font).toEqual(["--font-sans"]);
      const stack = TOKENS.get(/^var\((--[\w-]+)\)$/.exec(swapped.get("--font-sans") ?? "")?.[1] ?? "");
      expect(stack, font).toMatch(/(sans-serif|serif|monospace)$/);
      expect(stack, font).not.toMatch(/url\(|--font-hanken/);
    }
    expect(rule(`[data-chat-font="hanken"]`).size).toBe(0);
  });
});

/**
 * The colour schemes (#125): each Settings offers recolours the primary colour (fills, text and lines, tints, focus)
 * and nothing else, so red still means danger, green success and amber a warning in every scheme.
 */
describe("Colour scheme tokens (#125)", () => {
  it("give every scheme offered its own rule, setting the primary roles and only those", () => {
    expect(COLOR_SCHEMES).toEqual(["orange", "teal", "blue", "violet", "graphite"]);
    for (const [scheme, tokens] of SCHEMES) expect([...tokens.keys()].sort(), scheme).toEqual([...SCHEME_ROLES].sort());
    for (const role of SCHEME_ROLES) expect(TOKENS.has(role), role).toBe(false);
  });

  it("make Orange the default: orange fills with dark navy text, a deeper orange for links and focus", () => {
    expect(DEFAULT_SETTINGS.color_scheme).toBe("orange");
    expect(colour("primary-fill", "light")).toBe("#ff9900");
    expect(colour("on-primary", "light")).toBe("#232f3e");
    expect(luminance(colour("primary", "light"))).toBeLessThan(luminance("#ff9900"));
    expect(colour("focus", "light")).not.toBe("#ff9900");
    // Its own lightened values on dark surfaces.
    for (const role of ["primary", "primary-hover", "primary-fill"]) {
      expect(luminance(colour(role, "dark")), role).toBeGreaterThan(luminance(colour(role, "light")));
    }
  });

  it("keep Teal as the palette was before schemes", () => {
    const before: Record<string, [string, string]> = {
      primary: ["#0a676d", "#5cc4c9"],
      "primary-hover": ["#085054", "#8ad8db"],
      "primary-fill": ["#0a676d", "#5cc4c9"],
      "primary-fill-hover": ["#085054", "#8ad8db"],
      "primary-tint": ["#eff8fa", "#10302f"],
      "primary-tint-strong": ["#cee6e7", "#17454a"],
      "on-primary": ["#ffffff", "#0b1d1f"],
      focus: ["#0a676d", "#5cc4c9"],
    };
    for (const [role, [light, dark]] of Object.entries(before)) {
      expect([colour(role, "light", "teal"), colour(role, "dark", "teal")], role).toEqual([light, dark]);
    }
  });

  it("keep red, green and amber the same in every scheme", () => {
    for (const role of ["danger", "danger-strong", "danger-bg", "success", "success-bg", "warning-bg", "warning-text"]) {
      for (const theme of ["light", "dark"] as const) {
        const values = new Set(COLOR_SCHEMES.map((scheme) => colour(role, theme, scheme)));
        expect(values.size, `${role} (${theme})`).toBe(1);
      }
    }
  });
});
