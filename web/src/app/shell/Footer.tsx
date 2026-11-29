"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { UserCtx } from "@/lib/events";
import { SettingsIcon, SignOutIcon } from "./icons";
import { useSettings } from "./SettingsContext";
import styles from "./shell.module.css";
import { IconButton, Tooltip } from "./Tooltip";

/** The sidebar's last row (#123): the officer's name, then Settings and Sign out as small icon controls. */
export function Footer({ user, settingsCurrent, onNavigate }: { user: UserCtx; settingsCurrent: boolean; onNavigate(): void }) {
  const router = useRouter();
  const { forget } = useSettings();

  async function signOut() {
    await forget();
    await fetch("/api/session", { method: "DELETE" });
    router.push("/sign-in");
    router.refresh();
  }

  return (
    <div className={styles.footer}>
      <p className={styles.officer}>
        <span className={styles.visuallyHidden}>Signed in as </span>
        {user.name}
      </p>
      <Tooltip label="Settings">
        {(id) => (
          <Link
            href="/settings"
            aria-labelledby={id}
            aria-current={settingsCurrent ? "page" : undefined}
            className={styles.iconControl}
            onClick={onNavigate}
          >
            <SettingsIcon />
          </Link>
        )}
      </Tooltip>
      <IconButton label="Sign out" onClick={() => void signOut()}>
        <SignOutIcon />
      </IconButton>
    </div>
  );
}
