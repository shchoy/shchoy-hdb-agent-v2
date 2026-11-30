"use client";

import { useId, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import styles from "./shell.module.css";

/**
 * The props of what holds a tooltip and its control (styles.tipped: hovering it or focusing its control by keyboard
 * shows the tooltip): Escape hides the tooltip until the pointer or focus leaves (WCAG 1.4.13).
 */
export function useDismissible() {
  const [dismissed, setDismissed] = useState(false);
  return {
    "data-dismissed": dismissed || undefined,
    onKeyDown: (event: KeyboardEvent) => event.key === "Escape" && setDismissed(true),
    onMouseLeave: () => setDismissed(false),
    onBlur: () => setDismissed(false),
  };
}

/**
 * An icon-only control's name, shown as a tooltip on hover and keyboard focus (#123). It names the control too
 * (`children` gets the ID of the tooltip's label for aria-labelledby). `shortcut` hints the control's keyboard
 * shortcut after the name (#126); the control announces it itself with aria-keyshortcuts. Above the control and
 * ending at its right edge (the sidebar's footer), or below it from its left edge (controls at the top left). Escape
 * hides it until the pointer or focus leaves (WCAG 1.4.13); the pointer can rest on it.
 */
export function Tooltip({
  label,
  shortcut,
  placement = "above",
  children,
}: {
  label: string;
  shortcut?: string;
  placement?: "above" | "below";
  children: (labelledBy: string) => ReactNode;
}) {
  const id = useId();
  const dismissible = useDismissible();
  return (
    <span className={styles.tipped} {...dismissible}>
      {children(id)}
      <span role="tooltip" className={styles.tip} data-placement={placement}>
        <span id={id}>{label}</span>
        {shortcut && <kbd aria-hidden="true">{shortcut}</kbd>}
      </span>
    </span>
  );
}

/**
 * An icon-only button named by its tooltip: the footer's Sign out (#123), Hide menu / Show menu and the controls beside
 * Show menu (#126). `keys` is its aria-keyshortcuts, hinted as `shortcut`. An `unavailable` one does nothing but stays
 * focusable (aria-disabled), so its tooltip, its only visible name, can still be read.
 */
export function IconButton({
  label,
  shortcut,
  keys,
  placement,
  unavailable = false,
  ref,
  onClick,
  children,
}: {
  label: string;
  shortcut?: string;
  keys?: string;
  placement?: "above" | "below";
  unavailable?: boolean;
  ref?: Ref<HTMLButtonElement>;
  onClick(): void;
  children: ReactNode;
}) {
  return (
    <Tooltip label={label} shortcut={shortcut} placement={placement}>
      {(id) => (
        <button
          ref={ref}
          type="button"
          aria-labelledby={id}
          aria-keyshortcuts={keys}
          aria-disabled={unavailable || undefined}
          className={styles.iconControl}
          onClick={() => !unavailable && onClick()}
        >
          {children}
        </button>
      )}
    </Tooltip>
  );
}
