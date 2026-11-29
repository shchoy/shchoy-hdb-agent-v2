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

describe("GET /api/settings: the background check (#123)", () => {
  it("returns the officer's settings from plg-api and rewrites the httpOnly cookie copy", async () => {
    const seen = recording("get", () => HttpResponse.json({ theme: "dark" }));

    const response = await GET(request("GET", signedIn));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ theme: "dark" });
    expect(seen).toEqual([{ user: "S05", body: null }]);
    const copy = setCookie(response, "plg_settings");
    expect(JSON.parse(copy!.value)).toEqual({ theme: "dark" });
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
    const seen = recording("patch", () => HttpResponse.json({ theme: "light" }));

    const response = await PATCH(request("PATCH", signedIn, { theme: "light" }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ theme: "light" });
    expect(seen).toEqual([{ user: "S05", body: { theme: "light" } }]);
    expect(JSON.parse(setCookie(response, "plg_settings")!.value)).toEqual({ theme: "light" });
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
