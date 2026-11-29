import { NextResponse, type NextRequest } from "next/server";
import { getSettings, plgApiUnavailable, saveSettings } from "@/lib/server/plg-api";
import { sessionStaffId } from "@/lib/server/session";
import { setSettingsCookie } from "@/lib/server/settings";
import type { SettingsUpdate } from "@/lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** plg-api's reply relayed; a 200 (the officer's settings) also rewrites the cookie copy the first paint uses. */
function relay(upstream: { status: number; body: unknown }): NextResponse {
  const response = NextResponse.json(upstream.body, { status: upstream.status });
  if (upstream.status === 200) setSettingsCookie(response, upstream.body);
  return response;
}

/** The background check on each page load (#123): the officer's settings as plg-api holds them (changed in another
 * browser, perhaps). Unreachable: 502, and the cookie copy stays as it was. */
export async function GET(request: NextRequest): Promise<Response> {
  const staffId = sessionStaffId(request);
  if (!staffId) return NextResponse.json({ detail: "Not signed in" }, { status: 401 });
  try {
    return relay(await getSettings(staffId));
  } catch {
    return plgApiUnavailable();
  }
}

/** Saves the settings the body names (the others keep their saved values); plg-api's reply or refusal is relayed. */
export async function PATCH(request: NextRequest): Promise<Response> {
  const staffId = sessionStaffId(request);
  if (!staffId) return NextResponse.json({ detail: "Not signed in" }, { status: 401 });
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ detail: "The settings to save are needed" }, { status: 422 });
  }
  try {
    return relay(await saveSettings(staffId, body as SettingsUpdate));
  } catch {
    return plgApiUnavailable();
  }
}
