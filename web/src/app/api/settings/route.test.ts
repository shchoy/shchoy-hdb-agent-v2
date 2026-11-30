// @vitest-environment node
import { http, HttpResponse } from "msw";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, PATCH } from "@/app/api/settings/route";
import { setCookie } from "@/test/cookies";
import { server } from "@/test/msw";
import { PLG_API } from "@/test/plg-api";

beforeEach(() => vi.stubEnv("PLG_API_URL", PLG_API));

const signedIn = "plg_user=S05";

function request(method: "GET" | "PATCH", cookie?: string, body?: unknown) {
  return new NextRequest("http://localhost/api/settings", {
    method,
    headers: { ...(cookie ? { cookie } : {}), "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function recording(method: "get" | "patch", reply: () => Response) {
  const seen: { user: string | null; body: unknown }[] = [];
  server.use(
    http[method](`${PLG_API}/settings`, async ({ request }) => {
      seen.push({ user: request.headers.get("x-plg-user"), body: await request.json().catch(() => null) });
      return reply();
    }),
  );
  return seen;
}

/** An officer's settings as plg-api holds them: the theme (#123), the conversation's text (#124), the colour scheme (#125),
 * the sidebar (#126), its width (#127) and what is folded in it (#128). */
const SAVED = {
  theme: "dark",
  chat_text_size: 125,
  chat_font: "serif",
  color_scheme: "teal",
  sidebar: "hidden",
  sidebar_width: 21.25,
  folded_sections: ["pinned", "recent"],
  folded_groups: ["0b9f3c4e-5d1a-4f6b-8c2d-7e9a1b3c5d7f"],
};

describe("GET /api/settings: the background check (#123)", () => {
  it("returns the officer's settings from plg-api and rewrites the httpOnly cookie copy", async () => {
    const seen = recording("get", () => HttpResponse.json(SAVED));

    const response = await GET(request("GET", signedIn));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(SAVED);
    expect(seen).toEqual([{ user: "S05", body: null }]);
    const copy = setCookie(response, "plg_settings");
    expect(JSON.parse(copy!.value)).toEqual(SAVED);
    expect(copy!.attributes).toMatch(/HttpOnly/i);
    expect(copy!.attributes).toMatch(/Path=\//);
  });

  it("leaves the cookie copy alone when plg-api can't be reached", async () => {
    server.use(http.get(`${PLG_API}/settings`, () => HttpResponse.error()));

    const response = await GET(request("GET", signedIn));

    expect(response.status).toBe(502);
    expect(setCookie(response, "plg_settings")).toBeUndefined();
  });

  it("is 401 when not signed in", async () => {
    expect((await GET(request("GET"))).status).toBe(401);
  });
});

describe("PATCH /api/settings: a save (#123)", () => {
  it("passes on only the settings named and rewrites the cookie copy with plg-api's reply", async () => {
    const after = { ...SAVED, chat_text_size: 150, color_scheme: "graphite" };
    const seen = recording("patch", () => HttpResponse.json(after));

    const response = await PATCH(request("PATCH", signedIn, { chat_text_size: 150, color_scheme: "graphite" }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(after);
    expect(seen).toEqual([{ user: "S05", body: { chat_text_size: 150, color_scheme: "graphite" } }]);
    expect(JSON.parse(setCookie(response, "plg_settings")!.value)).toEqual(after);
  });

  it("keeps the cookie copy to the values offered: an unknown one is copied as its default (#124, #125, #126, #127, #128)", async () => {
    recording("patch", () =>
      HttpResponse.json({
        theme: "dark",
        chat_text_size: 175,
        chat_font: "fancy",
        color_scheme: "sepia",
        sidebar: "rail",
        sidebar_width: 21.3,
        folded_sections: ["archive"],
        folded_groups: "0b9f3c4e-5d1a-4f6b-8c2d-7e9a1b3c5d7f",
      }),
    );

    const response = await PATCH(request("PATCH", signedIn, { theme: "dark" }));

    expect(JSON.parse(setCookie(response, "plg_settings")!.value)).toEqual({
      theme: "dark",
      chat_text_size: 100,
      chat_font: "hanken",
      color_scheme: "orange",
      sidebar: "shown",
      sidebar_width: 17,
      folded_sections: [],
      folded_groups: [],
    });
  });

  it("relays plg-api's refusal and keeps the cookie copy", async () => {
    recording("patch", () => HttpResponse.json({ detail: [{ msg: "bad theme" }] }, { status: 422 }));

    const response = await PATCH(request("PATCH", signedIn, { theme: "blue" }));

    expect(response.status).toBe(422);
    expect(setCookie(response, "plg_settings")).toBeUndefined();
  });

  it("is 502 when plg-api can't be reached, 401 when not signed in, 422 without an object", async () => {
    server.use(http.patch(`${PLG_API}/settings`, () => HttpResponse.error()));

    const unreachable = await PATCH(request("PATCH", signedIn, { theme: "dark" }));
    expect(unreachable.status).toBe(502);
    expect(setCookie(unreachable, "plg_settings")).toBeUndefined();
    expect((await PATCH(request("PATCH", undefined, { theme: "dark" }))).status).toBe(401);
    expect((await PATCH(request("PATCH", signedIn, "dark"))).status).toBe(422);
  });
});
