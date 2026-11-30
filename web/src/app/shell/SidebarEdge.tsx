"use client";

import { useEffect, useRef, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { SIDEBAR_WIDTH, sidebarWidth } from "@/lib/settings";
import styles from "./shell.module.css";

/** Arrow keys step half a rem; Page Up / Page Down 2rem; Home / End go to the limits. */
const STEPS: Record<string, (width: number) => number> = {
  ArrowRight: (w) => w + 0.5,
  ArrowUp: (w) => w + 0.5,
  ArrowLeft: (w) => w - 0.5,
  ArrowDown: (w) => w - 0.5,
  PageUp: (w) => w + 2,
  PageDown: (w) => w - 2,
  Home: () => SIDEBAR_WIDTH.min,
  End: () => SIDEBAR_WIDTH.max,
};

/** One rem in CSS pixels (the root font size; 16 where the browser can't say). */
function remPixels(): number {
  return parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
}

/**
 * The sidebar's right edge on a desktop (#127): a vertical separator the officer drags (or steps by keyboard) to make
 * the sidebar wider or narrower, between 14rem and 28rem. While dragged the width follows the pointer (`onResize`) and
 * is saved once, when the drag ends (`onCommit`); a key step is saved as it is made; a double click goes back to
 * 17rem. Below a tablet width (the drawer) it isn't shown (shell.module.css).
 */
export function SidebarEdge({
  width,
  onResize,
  onCommit,
}: {
  width: number;
  /** The width while dragged, not yet saved; null once the drag is over. */
  onResize: (width: number | null) => void;
  onCommit: (width: number) => void;
}) {
  /** The drag under way: where the pointer and the width started, and the width it has reached. */
  const drag = useRef<{ x: number; from: number; to: number } | null>(null);
  /** Ends the drag under way, if any (also on unmount). */
  const stop = useRef<() => void>(() => {});

  useEffect(() => () => stop.current(), []);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault(); // no text selected along the way
    stop.current();
    drag.current = { x: event.clientX, from: width, to: width };
    const rem = remPixels();
    const move = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      d.to = sidebarWidth(d.from + (e.clientX - d.x) / rem);
      onResize(d.to);
    };
    const end = () => {
      const d = drag.current;
      stop.current();
      if (!d) return;
      if (d.to !== d.from) onCommit(d.to); // applied at once, so dropping the dragged width shows no jump
      onResize(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    document.documentElement.dataset.resizing = "sidebar"; // the resize cursor everywhere while dragging
    stop.current = () => {
      drag.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      delete document.documentElement.dataset.resizing;
      stop.current = () => {};
    };
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = STEPS[event.key];
    if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const next = sidebarWidth(step(width));
    if (next !== width) onCommit(next);
  };

  return (
    <div
      role="separator"
      aria-label="Resize menu"
      aria-orientation="vertical"
      aria-controls="app-sidebar"
      aria-valuemin={SIDEBAR_WIDTH.min}
      aria-valuemax={SIDEBAR_WIDTH.max}
      aria-valuenow={width}
      aria-valuetext={`${width} rem wide`}
      tabIndex={0}
      className={styles.edge}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => {
        if (width !== SIDEBAR_WIDTH.default) onCommit(SIDEBAR_WIDTH.default);
      }}
    />
  );
}
