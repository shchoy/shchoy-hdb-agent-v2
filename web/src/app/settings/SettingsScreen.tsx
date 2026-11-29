"use client";

import { useState } from "react";
import {
  CHAT_FONTS,
  CHAT_TEXT_SIZES,
  chatTextAttributes,
  COLOR_SCHEMES,
  DEFAULT_SETTINGS,
  stepChatTextSize,
  THEMES,
  type ChatFont,
  type ChatTextSize,
  type ColorScheme,
  type OfficerSettings,
  type SettingsUpdate,
  type ThemeChoice,
} from "@/lib/settings";
import { useSettings } from "../shell/SettingsContext";
import styles from "./settings.module.css";

const THEME_LABELS: Record<ThemeChoice, string> = { light: "Light", dark: "Dark", system: "System" };

/** Each colour scheme is named by its colour alone (#125). */
const SCHEME_LABELS: Record<ColorScheme, string> = {
  orange: "Orange",
  teal: "Teal",
  blue: "Blue",
  violet: "Violet",
  graphite: "Graphite",
};

const FONT_LABELS: Record<ChatFont, string> = {
  hanken: "Hanken Grotesk",
  system: "System sans",
  serif: "Serif",
  rounded: "Rounded",
  mono: "Monospace",
};

const SMALLEST = CHAT_TEXT_SIZES[0];
const LARGEST = CHAT_TEXT_SIZES[CHAT_TEXT_SIZES.length - 1];

/**
 * The officer's own settings (#123), saved for them in plg-api: they follow the officer to any browser. A change
 * applies at once; if it couldn't be saved a quiet status says so (the change stays for now).
 */
export function SettingsScreen() {
  const { settings, save } = useSettings();
  const [status, setStatus] = useState("");

  async function change(changes: SettingsUpdate) {
    setStatus("");
    setStatus((await save(changes)) ? "" : "Couldn't save settings");
  }

  return (
    <>
      <section aria-labelledby="appearance-heading" className={styles.section}>
        <h2 id="appearance-heading">Appearance</h2>
        <div role="radiogroup" aria-labelledby="theme-label" aria-describedby="theme-hint" className={styles.setting}>
          <span id="theme-label" className={styles.label}>
            Theme
          </span>
          <div className={styles.choices}>
            {THEMES.map((value) => (
              <label key={value} className={styles.choice}>
                <input
                  type="radio"
                  name="theme"
                  value={value}
                  checked={settings.theme === value}
                  onChange={() => void change({ theme: value })}
                />
                <span>{THEME_LABELS[value]}</span>
              </label>
            ))}
          </div>
          <p id="theme-hint" className={styles.hint}>
            System follows your device. Your settings are saved for you, in any browser you sign in to.
          </p>
        </div>
        <div role="radiogroup" aria-labelledby="scheme-label" aria-describedby="scheme-hint" className={styles.setting}>
          <span id="scheme-label" className={styles.label}>
            Colour
          </span>
          <div className={styles.schemes}>
            {COLOR_SCHEMES.map((value) => (
              <label key={value} className={styles.scheme}>
                <input
                  type="radio"
                  name="color-scheme"
                  value={value}
                  checked={settings.color_scheme === value}
                  onChange={() => void change({ color_scheme: value })}
                />
                {/* Painted by its own scheme's colours (globals.css), whichever scheme the app is in. */}
                <span aria-hidden="true" data-color-scheme={value} className={styles.swatch} />
                {SCHEME_LABELS[value]}
              </label>
            ))}
          </div>
          <p id="scheme-hint" className={styles.hint}>
            Buttons, links and the current item, in Light and Dark. Red, green and amber keep their meaning.
          </p>
        </div>
      </section>
      <ConversationText settings={settings} onChange={(changes) => void change(changes)} />
      <p role="status" aria-label="Settings updates" className={styles.status}>
        {status}
      </p>
    </>
  );
}

/**
 * The Ask conversation's text size and font (#124). The steps buttons stay focusable at their ends (aria-disabled),
 * so stepping by keyboard never drops focus; the size shown is a live region.
 */
function ConversationText({
  settings,
  onChange,
}: {
  settings: OfficerSettings;
  onChange: (changes: SettingsUpdate) => void;
}) {
  const { chat_text_size: size, chat_font: font } = settings;
  const resize = (next: ChatTextSize) => {
    if (next !== size) onChange({ chat_text_size: next });
  };
  return (
    <section aria-labelledby="conversation-text-heading" className={styles.section}>
      <h2 id="conversation-text-heading">Conversation text</h2>
      <p className={styles.hint}>
        For the Ask screen: questions, answers, sources and the question box. The sidebar and other screens keep
        their own.
      </p>
      <div role="group" aria-labelledby="size-label" className={styles.setting}>
        <span id="size-label" className={styles.label}>
          Text size
        </span>
        <div className={styles.stepper}>
          <button
            type="button"
            aria-disabled={size === SMALLEST || undefined}
            onClick={() => resize(stepChatTextSize(size, -1))}
          >
            <span aria-hidden="true" className={styles.glyph}>
              A−
            </span>{" "}
            Smaller
          </button>
          <output aria-live="polite" className={styles.size}>
            {size}%
          </output>
          <button
            type="button"
            aria-disabled={size === LARGEST || undefined}
            onClick={() => resize(stepChatTextSize(size, 1))}
          >
            <span aria-hidden="true" className={styles.glyph}>
              A+
            </span>{" "}
            Larger
          </button>
          <button
            type="button"
            aria-disabled={size === DEFAULT_SETTINGS.chat_text_size || undefined}
            onClick={() => resize(DEFAULT_SETTINGS.chat_text_size)}
          >
            Reset
          </button>
        </div>
      </div>
      <div role="radiogroup" aria-labelledby="font-label" className={styles.setting}>
        <span id="font-label" className={styles.label}>
          Font
        </span>
        <div className={styles.fonts}>
          {CHAT_FONTS.map((value) => (
            <label key={value} className={styles.font}>
              <input
                type="radio"
                name="chat-font"
                value={value}
                checked={font === value}
                onChange={() => onChange({ chat_font: value })}
              />
              {/* Each name in its own font. */}
              <span data-chat-font={value}>{FONT_LABELS[value]}</span>
            </label>
          ))}
        </div>
      </div>
      <figure aria-labelledby="preview-label" className={styles.preview}>
        <figcaption id="preview-label" className={styles.label}>
          Preview
        </figcaption>
        <p {...chatTextAttributes(settings)}>
          A letter of demand is issued once a tenant&apos;s rent is 60 days overdue, under PLG-POL-003.
        </p>
      </figure>
    </section>
  );
}
