// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { DELETE, POST } from "@/app/api/session/route";
import type { OfficerSettings } from "@/lib/settings";
import { setCookie } from "@/test/cookies";
import { server } from "@/test/msw";
import { PLG_API, personasApi } from "@/test/plg-api";

function signIn(body: unknown): Promise<Response> {
  return POST(
    new NextRequest("http://localhost/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

/** Each persona's settings as plg-api holds them (#123, #124, #125, #126, #127, #128). */
const SAVED: Record<string, OfficerSettings> = {
  S01: {
    theme: "dark",
    chat_text_size: 150,
    chat_font: "mono",
    color_scheme: "blue",
    sidebar: "hidden",
    sidebar_width: 28,
    folded_sections: ["recent"],
    folded_groups: ["0b9f3c4e-5d1a-4f6b-8c2d-7e9a1b3c5d7f"],
  },
  S04: {
    theme: "light",
    chat_text_size: 100,
    chat_font: "hanken",
    color_scheme: "orange",
    sidebar: "shown",
    sidebar_width: 17,
    folded_sections: [],
    folded_groups: [],
  },
};

beforeEach(() => {
  vi.stubEnv("PLG_API_URL", PLG_API);
  server.use(
    personasApi,
    http.get(`${PLG_API}/settings`, ({ request }) => HttpResponse.json(SAVED[request.headers.get("x-plg-user") ?? ""] ?? null)),
  );
});

describe("POST /api/session", () => {
  it("sets an httpOnly plg_user cookie for a known persona", async () => {
    const response = await signIn({ staff_id: "S04" });

    expect(response.status).toBe(204);
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^plg_user=S04;/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).toMatch(/Path=\//);
  });

  it("loads that officer's settings into the cookie copy, so switching persona switches settings (#123)", async () => {
    const first = await signIn({ staff_id: "S04" });
    expect(JSON.parse(setCookie(first, "plg_settings")!.value)).toEqual(SAVED.S04);
    expect(setCookie(first, "plg_settings")!.attributes).toMatch(/HttpOnly/i);

    const second = await signIn({ staff_id: "S01" });
    expect(JSON.parse(setCookie(second, "plg_settings")!.value)).toEqual(SAVED.S01);
  });

  it("retires the old per-browser theme cookie: a choice saved there is not carried over (#123)", async () => {
    const response = await signIn({ staff_id: "S04" });

    expect(setCookie(response, "plg_theme")).toEqual({ value: "", attributes: expect.stringMatching(/Expires=Thu, 01 Jan 1970/i) });
  });

  it("signs in with the default settings when plg-api can't give them", async () => {
    server.use(http.get(`${PLG_API}/settings`, () => HttpResponse.error()));

    const response = await signIn({ staff_id: "S04" });

    expect(response.status).toBe(204);
    expect(setCookie(response, "plg_settings")).toEqual({ value: "", attributes: expect.stringMatching(/Max-Age=0/i) });
  });

  it("rejects an unknown persona without setting a cookie", async () => {
    const response = await signIn({ staff_id: "S99" });

    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("rejects a request without a staff ID", async () => {
    const response = await signIn({});

    expect(response.status).toBe(400);
    expect(response.headers.get("set-cookie")).toBeNull();
  });
});

describe("DELETE /api/session", () => {
  it("clears the plg_user cookie", async () => {
    const response = await DELETE();

    expect(response.status).toBe(204);
    expect(response.headers.get("set-cookie")).toMatch(/^plg_user=;.*(Max-Age=0|Expires=Thu, 01 Jan 1970)/i);
  });

  it("clears the settings cookie copy (#123)", async () => {
    const response = await DELETE();

    expect(setCookie(response, "plg_settings")).toEqual({ value: "", attributes: expect.stringMatching(/Max-Age=0/i) });
  });
});
