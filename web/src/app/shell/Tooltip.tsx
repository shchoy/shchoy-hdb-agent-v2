"use client";

import { useId, useState, type ReactNode } from "react";
import styles from "./shell.module.css";

/**
 * An icon-only control's name, shown as a tooltip on hover and keyboard focus (#123). It names the control too
 * (`children` gets the tooltip's ID for aria-labelledby). Escape hides it until the pointer or focus leaves (WCAG
 * 1.4.13); the pointer can rest on it.
 */
export function Tooltip({ label, children }: { label: string; children: (labelledBy: string) => ReactNode }) {
  const id = useId();
  const [dismissed, setDismissed] = useState(false);
  return (
    <span
      className={styles.tipped}
      data-dismissed={dismissed || undefined}
      onKeyDown={(event) => event.key === "Escape" && setDismissed(true)}
      onMouseLeave={() => setDismissed(false)}
      onBlur={() => setDismissed(false)}
    >
      {children(id)}
      <span role="tooltip" id={id} className={styles.tip}>
        {label}
      </span>
    </span>
  );
}
