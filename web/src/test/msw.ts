import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { DEFAULT_SETTINGS, type OfficerSettings } from "@/lib/settings";

/**
 * One MSW server for every test; each test installs its own handlers with `server.use`. The handlers given here
 * survive `resetHandlers`: an officer has no conversation groups (#100) and the default settings (#123: the shell's
 * background check), and a save is accepted (#128: sidebar folds waiting to be saved go when the shell unmounts),
 * unless a test says otherwise.
 */
export const server = setupServer(
  http.get("/api/groups", () => HttpResponse.json({ groups: [], recent: 0 })),
  http.get("/api/settings", () => HttpResponse.json(DEFAULT_SETTINGS)),
  http.patch("/api/settings", async ({ request }) =>
    HttpResponse.json({ ...DEFAULT_SETTINGS, ...((await request.json()) as object) }),
  ),
);

/** Records the settings saves (PATCH /api/settings) from now on, each answered as plg-api would: the officer's settings
 * after it (the defaults plus the changes). */
export function settingsSaves(): Partial<OfficerSettings>[] {
  const saves: Partial<OfficerSettings>[] = [];
  server.use(
    http.patch("/api/settings", async ({ request }) => {
      const changes = (await request.json()) as Partial<OfficerSettings>;
      saves.push(changes);
      return HttpResponse.json({ ...DEFAULT_SETTINGS, ...changes });
    }),
  );
  return saves;
}
