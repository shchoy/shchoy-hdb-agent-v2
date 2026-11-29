import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { DEFAULT_SETTINGS } from "@/lib/settings";

/**
 * One MSW server for every test; each test installs its own handlers with `server.use`. The handlers given here
 * survive `resetHandlers`: an officer has no conversation groups (#100) and the default settings (#123: the shell's
 * background check) unless a test says otherwise.
 */
export const server = setupServer(
  http.get("/api/groups", () => HttpResponse.json([])),
  http.get("/api/settings", () => HttpResponse.json(DEFAULT_SETTINGS)),
);
