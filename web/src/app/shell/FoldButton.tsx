"use client";

import type { Ref } from "react";
import { ChevronIcon } from "./icons";
import styles from "./shell.module.css";

/**
 * The disclosure button that folds a sidebar section (#128: Pinned, Groups, Recent conversations) or a conversation
 * group (#100): a chevron, then the name and, given one, how many conversations it holds. With a count it is named
 * "<name>, <n> conversations" by one hidden text, so the name begins with what is shown.
 */
export function FoldButton({
  ref,
  name,
  count,
  expanded,
  controls,
  onToggle,
}: {
  ref?: Ref<HTMLButtonElement>;
  name: string;
  count?: number;
  expanded: boolean;
  /** The ID of what it folds, rendered only while unfolded. */
  controls: string;
  onToggle(): void;
}) {
  return (
    <button
      ref={ref}
      type="button"
      className={styles.toggle}
      aria-expanded={expanded}
      aria-controls={expanded ? controls : undefined}
      onClick={onToggle}
    >
      <ChevronIcon />
      {count === undefined ? (
        <span className={styles.groupTitle}>{name}</span>
      ) : (
        <>
          <span className={styles.groupTitle} aria-hidden="true">
            {name}
          </span>
          <span className={styles.count} aria-hidden="true">
            {count}
          </span>
          <span className={styles.visuallyHidden}>{`${name}, ${count} conversation${count === 1 ? "" : "s"}`}</span>
        </>
      )}
    </button>
  );
}
