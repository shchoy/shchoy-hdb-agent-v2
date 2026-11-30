"use client";

import type { Ref } from "react";
import { ChevronIcon } from "./icons";
import styles from "./shell.module.css";

/** A number after a fold button's name, and what it counts in words ("2 conversations"). */
type Counted = { count: number; words: string };

/**
 * The disclosure button that folds a sidebar section (#128: Pinned, Groups, Recent conversations; Workspace, #129) or a
 * conversation group (#100): a chevron, then the name and, given one, how many conversations it holds. With a count it
 * is named "<name>, <n> conversations" by one hidden text, so the name begins with what is shown.
 *
 * A `badge` is a red count in its place, named likewise in its own words (#129: Workspace folded while approvals
 * wait, "Workspace, 2 pending approvals").
 */
export function FoldButton({
  ref,
  name,
  count,
  badge,
  expanded,
  controls,
  onToggle,
}: {
  ref?: Ref<HTMLButtonElement>;
  name: string;
  count?: number;
  badge?: Counted;
  expanded: boolean;
  /** The ID of what it folds, rendered only while unfolded. */
  controls: string;
  onToggle(): void;
}) {
  const counted = badge ?? (count === undefined ? undefined : { count, words: `${count} conversation${count === 1 ? "" : "s"}` });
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
      {counted === undefined ? (
        <span className={styles.groupTitle}>{name}</span>
      ) : (
        <>
          <span className={styles.groupTitle} aria-hidden="true">
            {name}
          </span>
          <span className={badge ? styles.badge : styles.count} aria-hidden="true">
            {counted.count}
          </span>
          <span className={styles.visuallyHidden}>{`${name}, ${counted.words}`}</span>
        </>
      )}
    </button>
  );
}
