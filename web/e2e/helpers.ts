import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";

/** The questions scripts/e2e_server.py scripts Claude's replies for. */
export const QUESTION = "When do we issue a letter of demand?";
export const FOLLOW_UP = "And how long does the tenant have to pay after that?";
export const REMINDER_GOLDEN_LEAF = "Draft a first reminder letter for Golden Leaf Minimart Pte Ltd's overdue rent";
export const REMINDER_HOMETOWN = "Draft a first reminder letter for Hometown Minimart Pte Ltd's overdue rent";
export const INBOX_QUESTION = "Process the latest email in the feedback inbox.";
/** Answered by the data agent: a rejected query, then one that ran (both SQL in Show steps). */
export const DATA_QUESTION = "Which tenancies have arrears above 3 months' rent?";
/** Asked with the site-visit note attached (#103); the scripted knowledge agent cites the note. */
export const UPLOAD_QUESTION = "What did we agree with the kiosk tenant at unit 01-17?";
export const UPLOAD_NOTE = {
  name: "site-visit.txt",
  mimeType: "text/plain",
  buffer: Buffer.from(
    "Site visit notes, Blk 123 Ang Mo Kio\n" +
      "The shutter of the kiosk at unit 01-17 is jammed and the tenant keeps the walkway blocked with crates.\n" +
      "The estate officer agreed a follow-up visit with the tenant on 14 October 2026.\n",
  ),
};

/** Attaches files with the composer's paperclip (through the browser's file chooser) and waits until each is ready. */
export async function attach(page: Page, ...files: { name: string; mimeType: string; buffer: Buffer }[]): Promise<void> {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach files" }).click();
  await (await chooser).setFiles(files);
  const attached = page.getByRole("list", { name: "Attached files" });
  for (const file of files) {
    await expect(attached.getByRole("listitem").filter({ hasText: file.name }).getByText("Ready")).toBeVisible({
      timeout: 60_000,
    });
  }
}

/** The personas the tests sign in as, by name, and their staff IDs. */
export const OFFICER = "Siti Aishah Yusof";
export const OTHER_OFFICER = "Grace Chua";
const STAFF_IDS = { [OFFICER]: "S05", [OTHER_OFFICER]: "S11" } as const;
type Persona = keyof typeof STAFF_IDS;

/** Mock sign-in as a persona (through the BFF's session endpoint, which sets the session cookie), then opens the
 * Ask screen once it is interactive. */
export async function signIn(page: Page, name: Persona): Promise<void> {
  // Retried: the BFF checks the persona with plg-api, which may be busy finishing an earlier test's run.
  await expect(async () => {
    const response = await page.request.post("/api/session", { data: { staff_id: STAFF_IDS[name] } });
    expect(response.ok()).toBe(true); // 204: signed in
  }).toPass({ timeout: 30_000 });
  await visit(page, "/");
  await expect(page.getByRole("heading", { name: "Ask the Super-Librarian" })).toBeVisible();
  // In the sidebar's footer, which the officer may have hidden (#126).
  await expect(page.getByText(`Signed in as ${name}`)).toBeAttached();
}

/** Opens a page and waits until it has loaded its data and React has hydrated it (the dev server compiles on first
 * visit, and a click before hydration is lost). */
export async function visit(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
}

/** Asks in the current conversation and waits until the answer has finished streaming (a knowledge search runs the
 * local cross-encoder: seconds each, more on a busy machine). */
export async function ask(page: Page, question: string): Promise<void> {
  await page.getByLabel("Your question").fill(question);
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  // The live run (not an earlier answer in the history) is this question's.
  await expect(page.locator("p", { hasText: `You asked: ${question}` })).toBeVisible();
  await expect(answer(page).getByRole("button", { name: "Helpful", exact: true })).toBeVisible({ timeout: 90_000 });
}

/** Starts a new conversation and asks in it. */
export async function askInNewConversation(page: Page, question: string): Promise<void> {
  await page.getByRole("button", { name: "New conversation" }).click();
  await ask(page, question);
}

/** How long the first source viewer may take to open: the dev server compiles the document routes on first use. */
export const FIRST_OPEN = { timeout: 60_000 };

/** How long a decision in the Approvals inbox may take: it resumes the run, which writes the Outbox and audit log. */
export const DECISION = { timeout: 60_000 };

/** The answer being (or just) streamed. */
export function answer(page: Page) {
  return page.getByRole("region", { name: "Answer" });
}

/** The sources panel an answer's `[n]` markers open. */
export function sourcesPanel(page: Page) {
  return page.getByRole("complementary", { name: "Sources" });
}

/** The `[n]` marker of an answer's source n (a button named by the source). */
export function marker(scope: Page | Locator, n: number) {
  return scope.getByRole("button", { name: new RegExp(`^\\[${n}\\] `) });
}

/** The signed-in user's thread with this title (its first question), via the BFF. */
export async function threadId(page: Page, title: string): Promise<string> {
  const response = await page.request.get("/api/threads");
  expect(response.status()).toBe(200);
  const threads = (await response.json()) as { thread_id: string; title: string }[];
  const thread = threads.find((t) => t.title === title);
  if (!thread) throw new Error(`No thread titled ${title}`);
  return thread.thread_id;
}

/** WCAG 2.1 A/AA violations axe rates serious or critical on the page as it is now. */
export async function seriousViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    // The app's only frame is a draft letter's preview, which runs no scripts (sandbox=""), so axe can't be injected
    // into it; the frame element itself (its title) is still checked on the page.
    .options({ iframes: false })
    // Without frames there are no frame results to combine in a helper page (which fails beside the sandboxed frame).
    .setLegacyMode(true)
    .analyze();
  return results.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => ({ id: v.id, impact: v.impact, help: v.help, targets: v.nodes.map((n) => n.target.join(" ")) }));
}

/** The sidebar's entry for the conversation open on the Ask screen (the innermost item: in a group, the group's
 * own item holds it too). */
export function openConversation(page: Page): Locator {
  return page
    .getByRole("navigation", { name: "Conversations" })
    .getByRole("listitem")
    .filter({ has: page.locator('[aria-current="true"]') })
    .last();
}

/** How many approvals wait for the signed-in officer: what the sidebar counts (#129). */
export async function pendingApprovals(page: Page): Promise<number> {
  let count = 0;
  // Retried, as in signIn: the dev server may reset a pooled connection.
  await expect(async () => {
    const response = await page.request.get("/api/approvals?status=pending");
    expect(response.ok()).toBe(true);
    count = ((await response.json()) as unknown[]).length;
  }).toPass({ timeout: 30_000 });
  return count;
}

/** The signed-in officer's groups in their order, and Recent conversations' place among them (#130), from plg-api. */
export async function listedGroups(page: Page): Promise<{ groups: { group_id: string; name: string }[]; recent: number }> {
  let listed = { groups: [] as { group_id: string; name: string }[], recent: 0 };
  // Retried, as in signIn: the dev server may reset a pooled connection.
  await expect(async () => {
    const response = await page.request.get("/api/groups");
    expect(response.ok()).toBe(true);
    listed = (await response.json()) as typeof listed;
  }).toPass({ timeout: 30_000 });
  return listed;
}

/** The Workspace heading's words for `n` approvals waiting (#129). */
export const waitingWords = (n: number) => `${n} pending approval${n === 1 ? "" : "s"}`;

/** Every setting's default (#123, #124, #125, #126, #127, #128). */
const DEFAULT_SETTINGS = {
  theme: "system",
  chat_text_size: 100,
  chat_font: "hanken",
  color_scheme: "orange",
  sidebar: "shown",
  sidebar_width: 17,
  folded_sections: [],
  folded_groups: [],
} as const;

/** Does `change` and waits until plg-api has saved the settings it changed (the sidebar's folds, #128, are saved
 * together a moment later). */
export async function savedAfter(page: Page, change: () => Promise<void>): Promise<void> {
  const saved = page.waitForResponse((r) => r.url().endsWith("/api/settings") && r.request().method() === "PATCH");
  await change();
  expect((await saved).ok()).toBe(true);
}

/** Saves settings for the signed-in officer through the BFF, which also rewrites the cookie copy the next page's
 * first paint uses. */
export async function saveSettings(page: Page, changes: Record<string, unknown>): Promise<void> {
  // Retried, as in signIn: the dev server may reset a pooled connection.
  await expect(async () => {
    expect((await page.request.patch("/api/settings", { data: changes })).ok()).toBe(true);
  }).toPass({ timeout: 30_000 });
}

/** Puts these personas' saved settings (#123) back to the defaults, so later tests on the shared server start from
 * them. Signs the page's browser in as each in turn. */
export async function resetSettings(page: Page, ...names: Persona[]): Promise<void> {
  for (const name of names) {
    await expect(async () => {
      expect((await page.request.post("/api/session", { data: { staff_id: STAFF_IDS[name] } })).ok()).toBe(true);
    }).toPass({ timeout: 30_000 });
    await saveSettings(page, DEFAULT_SETTINGS);
  }
}

/** An element's computed font size and family. */
export function fontOf(locator: Locator): Promise<{ size: string; family: string }> {
  return locator.evaluate((e) => ({ size: getComputedStyle(e).fontSize, family: getComputedStyle(e).fontFamily }));
}

/**
 * What in `scope` doesn't fit (#124), as it is laid out now: an element sticking out of the window's sides (or out of
 * the box that clips it), a control whose text overflows it, or two controls overlapping. Tables and code blocks are
 * left out: they scroll sideways inside their own box by design (the box itself must fit). Empty when all fits.
 */
export function layoutProblems(scope: Locator): Promise<string[]> {
  return scope.evaluate((root) => {
    const problems: string[] = [];
    const label = (e: Element) => `<${e.tagName.toLowerCase()}> "${(e.textContent ?? "").trim().slice(0, 40)}"`;
    const shown = [root, ...root.querySelectorAll("*")].filter((e) => {
      const box = e.getBoundingClientRect();
      return box.width > 1 && box.height > 1 && getComputedStyle(e).visibility !== "hidden"; // not visually hidden
    });
    const clipper = (e: Element) => {
      for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) {
        if (getComputedStyle(a).overflowX !== "visible") return a.getBoundingClientRect();
      }
      return null;
    };
    for (const e of shown) {
      if (e.closest("table, pre")) continue;
      const box = e.getBoundingClientRect();
      const clip = clipper(e);
      const [left, right] = [Math.max(clip?.left ?? 0, 0), Math.min(clip?.right ?? innerWidth, innerWidth)];
      if (box.left < left - 1 || box.right > right + 1) problems.push(`cut off at the side: ${label(e)}`);
    }
    const controls = shown.filter((e) => e.matches("button, a[href], input, select, textarea, summary"));
    for (const e of controls) {
      if (e.matches("textarea")) continue; // its text scrolls inside it
      if (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1) problems.push(`text overflows: ${label(e)}`);
    }
    for (const [i, a] of controls.entries()) {
      for (const b of controls.slice(i + 1)) {
        if (a.contains(b) || b.contains(a)) continue;
        const overlap = [...a.getClientRects()].some((p) =>
          [...b.getClientRects()].some(
            (q) => Math.min(p.right, q.right) - Math.max(p.left, q.left) > 1 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 1,
          ),
        );
        if (overlap) problems.push(`overlap: ${label(a)} and ${label(b)}`);
      }
    }
    return problems;
  });
}

/** The staff ID a persona signs in as. */
export function staffId(name: Persona): string {
  return STAFF_IDS[name];
}
