import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { currentUser } from "@/lib/server/session";
import { currentSettings } from "@/lib/server/settings";
import { AppShell } from "../shell/AppShell";
import { SettingsRoot } from "../shell/SettingsContext";

export const dynamic = "force-dynamic";

/** Every signed-in screen sits in the one app shell (sidebar + screen), with the officer's settings (#123); signed
 * out, it is the sign-in page. */
export default async function ShellLayout({ children }: { children: ReactNode }) {
  const user = await currentUser();
  if (!user) redirect("/sign-in");
  return (
    <SettingsRoot initial={await currentSettings()}>
      <AppShell user={user}>{children}</AppShell>
    </SettingsRoot>
  );
}
