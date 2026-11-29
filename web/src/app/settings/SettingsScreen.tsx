"use client";

import { useState } from "react";
import { THEMES, type ThemeChoice } from "@/lib/settings";
import { useSettings } from "../shell/SettingsContext";
import styles from "./settings.module.css";

const LABELS: Record<ThemeChoice, string> = { light: "Light", dark: "Dark", system: "System" };

/**
 * The officer's own settings (#123), saved for them in plg-api: they follow the officer to any browser. A change
 * applies at once; if it couldn't be saved a quiet status says so (the change stays for now).
 */
export function SettingsScreen() {
  const { settings, save } = useSettings();
  const [status, setStatus] = useState("");

  async function change(theme: ThemeChoice) {
    setStatus("");
    setStatus((await save({ theme })) ? "" : "Couldn't save settings");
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
                  onChange={() => void change(value)}
                />
                <span>{LABELS[value]}</span>
              </label>
            ))}
          </div>
          <p id="theme-hint" className={styles.hint}>
            System follows your device. Your settings are saved for you, in any browser you sign in to.
          </p>
        </div>
      </section>
      <p role="status" aria-label="Settings updates" className={styles.status}>
        {status}
      </p>
    </>
  );
}
