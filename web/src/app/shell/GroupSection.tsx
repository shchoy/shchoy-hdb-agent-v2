"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode, type Ref } from "react";
import type { Group } from "@/lib/events";
import { FoldButton } from "./FoldButton";
import { MoreIcon, PlusIcon } from "./icons";
import { MENU_ITEMS, onMenuKey, refusalDetail, setPinned, tidy, type DragHandle, type DropZone } from "./menu";
import { useShell } from "./ShellContext";
import styles from "./shell.module.css";

type Mode = "idle" | "menu" | "rename" | "confirm";

/**
 * One of the officer's conversation groups (#100) in the sidebar: a disclosure button (name and count) that collapses
 * or expands its conversations, and its Options menu (Rename group, Pin / Unpin group (#102), Delete group). Deleting
 * asks first; the group's conversations go back to Recent, none is deleted. Move up / Move down (#101) reorder the
 * groups: the keyboard way to do what dragging the group's row onto another group does (not offered for a pinned group,
 * which keeps its place in Pinned). The whole group is a drop zone for conversations (and, unpinned, for groups).
 */
export function GroupSection({
  group,
  count,
  expanded,
  onToggle,
  onRenamed,
  onDeleted,
  onPinned,
  focusOptions = false,
  onFocused,
  position,
  onMove,
  drag,
  drop,
  children,
}: {
  group: Group;
  count: number;
  expanded: boolean;
  onToggle(): void;
  onRenamed(name: string): void;
  onDeleted(): void;
  /** Pinned (its new place in Pinned) or unpinned (null) (#102). */
  onPinned(pinned: number | null): void;
  /** Focus its Options button once shown (it has just been pinned or unpinned, so the old one went). */
  focusOptions?: boolean;
  /** Its Options button has taken the focus `focusOptions` asked for. */
  onFocused?(): void;
  /** Where it is among the officer's unpinned groups and Recent conversations (#130); none: no Move up / down. */
  position?: Position;
  /** Move it to this index among them (#101); resolves to the refusal shown, or null once moved. */
  onMove?(index: number): Promise<string | null>;
  /** Makes its row (name and Options) draggable (#101). */
  drag?: DragHandle;
  /** It takes dropped conversations and groups (#101). */
  drop?: DropZone;
  /** Its conversations (ConversationItems), newest first. */
  children: ReactNode;
}) {
  const shell = useShell();
  const [mode, setMode] = useState<Mode>("idle");
  const [name, setName] = useState(group.name);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const options = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const id = useId();

  useEffect(() => {
    if (!focusOptions) return;
    options.current?.focus();
    onFocused?.();
  }, [focusOptions, onFocused]);

  useEffect(() => {
    if (mode === "menu") menu.current?.querySelector<HTMLElement>(MENU_ITEMS)?.focus();
    else if (mode === "rename") {
      field.current?.focus();
      field.current?.select();
    } else if (mode === "confirm") cancel.current?.focus();
    else if (refocus.current) {
      refocus.current = false;
      options.current?.focus();
    }
  }, [mode]);

  const url = `/api/groups/${encodeURIComponent(group.group_id)}`;

  function close() {
    refocus.current = true;
    setMode("idle");
  }

  function cancelChange() {
    setError(null);
    close();
  }

  function onEscape(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    event.preventDefault();
    cancelChange();
  }

  async function rename(event: FormEvent) {
    event.preventDefault();
    const next = tidy(name);
    if (!next) return setError("Give the group a name.");
    if (next === group.name) return close();
    setWorking(true);
    try {
      const response = await fetch(url, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: next }),
      });
      if (!response.ok) {
        if (response.status === 404) shell.refresh(); // deleted elsewhere: the sidebar catches up
        return setError(await refusalDetail(response, "The group couldn't be renamed."));
      }
      setError(null);
      onRenamed(next);
      close();
    } catch {
      setError("The group couldn't be renamed. Try again.");
    } finally {
      setWorking(false);
    }
  }

  async function remove() {
    setWorking(true);
    try {
      const response = await fetch(url, { method: "DELETE" });
      // 404: already deleted (in another browser), which is what was asked.
      if (!response.ok && response.status !== 404)
        return setError(await refusalDetail(response, "The group couldn't be deleted."));
      onDeleted();
    } catch {
      setError("The group couldn't be deleted. Try again.");
    } finally {
      setWorking(false);
    }
  }

  async function pin() {
    setWorking(true);
    const result = await setPinned("groups", group.group_id, group.pinned == null);
    setWorking(false);
    if ("refused" in result) {
      if (result.stale) shell.refresh();
      setError(result.refused);
      return close();
    }
    setError(null);
    setMode("idle");
    onPinned(result.pinned); // it moves (into or out of Pinned): the shell puts the focus on its Options there
  }

  async function move(index: number) {
    if (!onMove) return;
    setWorking(true);
    refocus.current = true; // back on Options once moved, even if the menu lost focus as the group moved
    const refused = await onMove(index);
    setWorking(false);
    setError(refused);
    setMode("idle");
  }

  const listId = `${id}-list`;

  return (
    <li className={styles.group} {...drop}>
      {mode === "rename" ? (
        <form className={styles.renameForm} onSubmit={rename} onKeyDown={onEscape}>
          <label className={styles.visuallyHidden} htmlFor={`${id}-name`}>
            Group name
          </label>
          <input
            ref={field}
            id={`${id}-name`}
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-error` : undefined}
          />
          <div className={styles.rowActions}>
            <button type="submit" disabled={working}>
              Save
            </button>
            <button type="button" onClick={cancelChange}>
              Cancel
            </button>
          </div>
          {error && (
            <p id={`${id}-error`} role="alert" className={styles.rowError}>
              {error}
            </p>
          )}
        </form>
      ) : (
        <div className={styles.row} draggable={drag ? true : undefined} {...drag}>
          <h3 className={styles.groupName}>
            <FoldButton name={group.name} count={count} expanded={expanded} controls={listId} onToggle={onToggle} />
          </h3>
          <button
            ref={options}
            type="button"
            className={styles.options}
            aria-haspopup="menu"
            aria-expanded={mode === "menu"}
            aria-controls={mode === "menu" ? `${id}-menu` : undefined}
            onClick={() => {
              setError(null);
              setMode(mode === "menu" ? "idle" : "menu");
            }}
          >
            <MoreIcon />
            <span className={styles.visuallyHidden}>Options for group {group.name}</span>
          </button>
        </div>
      )}
      {mode === "menu" && (
        <ul
          ref={menu}
          id={`${id}-menu`}
          role="menu"
          aria-label={`Group ${group.name}`}
          className={styles.menu}
          onKeyDown={(e) => onMenuKey(e, close, () => setMode("idle"))}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget) && e.relatedTarget !== options.current) setMode("idle");
          }}
        >
          <li role="none">
            <button type="button" role="menuitem" tabIndex={-1} onClick={() => (setName(group.name), setMode("rename"))}>
              Rename group
            </button>
          </li>
          <li role="none">
            <button type="button" role="menuitem" tabIndex={-1} disabled={working} onClick={() => void pin()}>
              {group.pinned == null ? "Pin group" : "Unpin group"}
            </button>
          </li>
          {position && <MoveItems position={position} working={working} onMove={(to) => void move(to)} />}
          <li role="none">
            <button type="button" role="menuitem" tabIndex={-1} onClick={() => setMode("confirm")}>
              Delete group
            </button>
          </li>
        </ul>
      )}
      {mode === "idle" && error && (
        <p role="alert" className={styles.rowError}>
          {error}
        </p>
      )}
      {mode === "confirm" && (
        <div role="group" aria-labelledby={`${id}-confirm`} className={styles.confirm} onKeyDown={onEscape}>
          <p id={`${id}-confirm`} className={styles.confirmText}>
            Delete group {group.name}?
          </p>
          <p className={styles.confirmNote}>Its conversations go back to Recent. None of them is deleted.</p>
          <div className={styles.rowActions}>
            <button type="button" data-variant="danger-solid" disabled={working} onClick={() => void remove()}>
              Delete group
            </button>
            <button ref={cancel} type="button" onClick={cancelChange}>
              Cancel
            </button>
          </div>
          {error && (
            <p role="alert" className={styles.rowError}>
              {error}
            </p>
          )}
        </div>
      )}
      {expanded &&
        (count === 0 ? (
          <p id={listId} className={styles.empty}>
            No conversations in this group.
          </p>
        ) : (
          <ul id={listId} aria-label={group.name} className={styles.groupList}>
            {children}
          </ul>
        ))}
    </li>
  );
}

/** Where an item is among the officer's unpinned groups and Recent conversations (0-based), and how many there are. */
type Position = { index: number; total: number };

/** Move up / Move down (#101), the menu items that are the keyboard way to drag a row among the others. */
function MoveItems({ position, working, onMove }: { position: Position; working: boolean; onMove(index: number): void }) {
  return (
    <>
      {position.index > 0 && (
        <li role="none">
          <button type="button" role="menuitem" tabIndex={-1} disabled={working} onClick={() => onMove(position.index - 1)}>
            Move up
          </button>
        </li>
      )}
      {position.index < position.total - 1 && (
        <li role="none">
          <button type="button" role="menuitem" tabIndex={-1} disabled={working} onClick={() => onMove(position.index + 1)}>
            Move down
          </button>
        </li>
      )}
    </>
  );
}

/**
 * Recent conversations (#130): the fixed group of the conversations in no group, which the officer places among their
 * groups. Its Options menu only moves it (Move up / Move down: it can't be renamed, pinned or deleted), offered while
 * there is a group to move it past; dragging its row onto a group does the same. It takes dropped conversations and groups.
 */
export function RecentSection({
  toggleRef,
  count,
  expanded,
  onToggle,
  position,
  onMove,
  drag,
  drop,
  children,
}: {
  /** Its fold button, which takes the focus when a conversation is deleted. */
  toggleRef: Ref<HTMLButtonElement>;
  /** How many conversations it holds; undefined until they have been listed. */
  count: number | undefined;
  expanded: boolean;
  onToggle(): void;
  position: Position;
  onMove(index: number): Promise<string | null>;
  drag: DragHandle;
  drop: DropZone;
  /** What it shows unfolded: its conversations, or why there are none. */
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const options = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const refocus = useRef(false);
  const id = useId();

  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>(MENU_ITEMS)?.focus();
    else if (refocus.current) {
      refocus.current = false;
      options.current?.focus();
    }
  }, [open]);

  function close() {
    refocus.current = true;
    setOpen(false);
  }

  async function move(index: number) {
    setWorking(true);
    refocus.current = true; // back on Options once moved, even if the menu lost focus as Recent moved
    const refused = await onMove(index);
    setWorking(false);
    setError(refused);
    setOpen(false);
  }

  return (
    <li className={styles.group} {...drop}>
      <div className={styles.row} draggable {...drag}>
        <h3 className={styles.groupName}>
          <FoldButton
            ref={toggleRef}
            name="Recent conversations"
            count={count}
            expanded={expanded}
            controls="recent-conversations"
            onToggle={onToggle}
          />
        </h3>
        {position.total > 1 && (
          <button
            ref={options}
            type="button"
            className={styles.options}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-controls={open ? `${id}-menu` : undefined}
            onClick={() => {
              setError(null);
              setOpen(!open);
            }}
          >
            <MoreIcon />
            <span className={styles.visuallyHidden}>Options for Recent conversations</span>
          </button>
        )}
      </div>
      {open && (
        <ul
          ref={menu}
          id={`${id}-menu`}
          role="menu"
          aria-label="Recent conversations"
          className={styles.menu}
          onKeyDown={(e) => onMenuKey(e, close, () => setOpen(false))}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget) && e.relatedTarget !== options.current) setOpen(false);
          }}
        >
          <MoveItems position={position} working={working} onMove={(to) => void move(to)} />
        </ul>
      )}
      {!open && error && (
        <p role="alert" className={styles.rowError}>
          {error}
        </p>
      )}
      {expanded && <div id="recent-conversations">{children}</div>}
    </li>
  );
}

/** "New group": a button that opens an inline name field; Enter creates, Escape cancels; focus returns to the button. */
export function NewGroup({ onCreated }: { onCreated(group: Group): void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const refocus = useRef(false);
  const id = useId();

  useEffect(() => {
    if (open) field.current?.focus();
    else if (refocus.current) {
      refocus.current = false;
      button.current?.focus();
    }
  }, [open]);

  function close() {
    refocus.current = true;
    setError(null);
    setName("");
    setOpen(false);
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    const next = tidy(name);
    if (!next) return setError("Give the group a name.");
    setWorking(true);
    try {
      const response = await fetch("/api/groups", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: next }),
      });
      if (!response.ok) return setError(await refusalDetail(response, "The group couldn't be created."));
      onCreated((await response.json()) as Group);
      close();
    } catch {
      setError("The group couldn't be created. Try again.");
    } finally {
      setWorking(false);
    }
  }

  if (!open)
    return (
      <button ref={button} type="button" className={styles.newGroup} onClick={() => setOpen(true)}>
        <PlusIcon />
        New group
      </button>
    );

  return (
    <form
      className={styles.renameForm}
      onSubmit={create}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        close();
      }}
    >
      <label className={styles.visuallyHidden} htmlFor={`${id}-name`}>
        Group name
      </label>
      <input
        ref={field}
        id={`${id}-name`}
        value={name}
        maxLength={80}
        placeholder="Group name"
        onChange={(e) => setName(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
      />
      <div className={styles.rowActions}>
        <button type="submit" disabled={working}>
          Create
        </button>
        <button type="button" onClick={close}>
          Cancel
        </button>
      </div>
      {error && (
        <p id={`${id}-error`} role="alert" className={styles.rowError}>
          {error}
        </p>
      )}
    </form>
  );
}
