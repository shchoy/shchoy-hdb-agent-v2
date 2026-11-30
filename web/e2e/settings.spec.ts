import { expect, test, type Page } from "@playwright/test";
import {
  DATA_QUESTION,
  OFFICER,
  OTHER_OFFICER,
  REMINDER_GOLDEN_LEAF,
  answer,
  ask,
  askInNewConversation,
  fontOf,
  pendingApprovals,
  resetSettings,
  saveSettings,
  savedAfter,
  signIn,
  staffId,
  visit,
  waitingWords,
} from "./helpers";

/** HDB red in the light theme (globals.css --color-danger): counts of approvals waiting (#129). */
const RED = "rgb(195, 20, 30)";

/** The page background each theme paints (globals.css --color-bg). */
const LIGHT = "rgb(255, 255, 255)";
const DARK = "rgb(21, 24, 27)";

function background(page: Page) {
  return page.evaluate(() => getComputedStyle(document.body).backgroundColor);
}

/** The colour scheme's fills as the officer sees them (#125, globals.css --color-primary-fill): Orange's in the
 * light and dark theme, and a few others'. */
const ORANGE = "rgb(255, 153, 0)";
const ORANGE_DARK = "rgb(255, 168, 51)";
const BLUE = "rgb(29, 95, 191)";
const BLUE_DARK = "rgb(127, 173, 245)";
const VIOLET = "rgb(109, 63, 192)";

/** Orange's deeper orange: its colour as text and lines (links, focus, button edges). */
const ORANGE_LINE = "rgb(166, 77, 0)";

/** The sidebar's main action, filled in the scheme's colour. */
function primaryFill(page: Page) {
  return page
    .getByRole("button", { name: "New conversation", exact: true })
    .evaluate((button) => getComputedStyle(button).backgroundColor);
}

function schemeChoice(page: Page, name: "Orange" | "Teal" | "Blue" | "Violet" | "Graphite") {
  return page.getByRole("main").getByRole("radiogroup", { name: "Colour" }).getByRole("radio", { name });
}

function themeChoice(page: Page, name: "Light" | "Dark" | "System") {
  return page.getByRole("main").getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name });
}

/** Opens Settings from the sidebar footer's cogwheel. */
async function openSettings(page: Page) {
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  await page.waitForLoadState("networkidle"); // the background check has answered
}

/** Chooses a theme on the Settings screen and waits until plg-api has saved it. */
async function choose(page: Page, name: "Light" | "Dark" | "System") {
  await savedAfter(page, () => themeChoice(page, name).check());
}

/** Signs out with the footer's button (the sign-in page then follows the light OS: the cookie copy is cleared) and
 * signs in as another persona on the sign-in page. */
async function switchPersona(page: Page, name: string) {
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect.poll(() => background(page)).toBe(LIGHT);
  await expect(page.locator("html")).toHaveAttribute("data-color-scheme", "orange");
  await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole("heading", { name: "Ask the Super-Librarian" })).toBeVisible();
  await page.waitForLoadState("networkidle");
}

/** The first byte of a page as the server renders it for this browser (its cookies). */
async function firstByte(page: Page, path: string) {
  return (await page.request.get(path)).text();
}

test.describe("with no saved choice", () => {
  for (const [colorScheme, expected, orange] of [
    ["light", LIGHT, ORANGE],
    ["dark", DARK, ORANGE_DARK],
  ] as const) {
    test.describe(`on a ${colorScheme} OS`, () => {
      test.use({ colorScheme });

      test(`the app is ${colorScheme}, in Orange (#125)`, async ({ page }) => {
        await signIn(page, OFFICER);
        await openSettings(page);
        await expect(themeChoice(page, "System")).toBeChecked();
        await expect(schemeChoice(page, "Orange")).toBeChecked();
        expect(await background(page)).toBe(expected);
        expect(await primaryFill(page)).toBe(orange);
      });
    });
  }
});

test.describe("on a light OS", () => {
  test.use({ colorScheme: "light" });
  test.afterEach(({ page }) => resetSettings(page, OFFICER, OTHER_OFFICER));

  test("Settings opens from the footer's cogwheel; Dark applies at once and is remembered; System follows the OS again", async ({
    page,
  }) => {
    await signIn(page, OFFICER);
    await expect(page.getByRole("navigation", { name: "Main" }).getByRole("radiogroup")).toHaveCount(0);
    const cog = page.getByRole("link", { name: "Settings", exact: true });
    await cog.hover();
    await expect(page.getByRole("tooltip", { name: "Settings" })).toBeVisible();
    await openSettings(page);
    await expect(cog).toHaveAttribute("aria-current", "page");

    await choose(page, "Dark");
    expect(await background(page)).toBe(DARK);
    await expect(page.getByRole("status", { name: "Settings updates" })).toBeEmpty();

    await visit(page, "/library");
    expect(await background(page)).toBe(DARK);
    // Rendered by the server in the page's first byte, so a reload never paints light first.
    expect(await firstByte(page, "/library")).toMatch(/<html[^>]*data-theme="dark"/);

    await visit(page, "/settings");
    await expect(themeChoice(page, "Dark")).toBeChecked();
    await choose(page, "System");
    expect(await background(page)).toBe(LIGHT);
    await page.reload();
    await expect(themeChoice(page, "System")).toBeChecked();
    expect(await background(page)).toBe(LIGHT);
  });

  test("a theme set in one browser is seen in another; a second persona keeps their own", async ({ page, browser }) => {
    await signIn(page, OFFICER);
    await openSettings(page);
    await choose(page, "Dark");

    // Another browser: the officer's choice is there from the first paint.
    const elsewhere = await browser.newPage({ colorScheme: "light" });
    try {
      await signIn(elsewhere, OFFICER);
      expect(await background(elsewhere)).toBe(DARK);
      expect(await firstByte(elsewhere, "/")).toMatch(/<html[^>]*data-theme="dark"/);

      // Signing out clears it; another persona in that browser has their own settings (the default), and keeps
      // their own choice.
      await switchPersona(elsewhere, OTHER_OFFICER);
      expect(await background(elsewhere)).toBe(LIGHT);
      await openSettings(elsewhere);
      await expect(themeChoice(elsewhere, "System")).toBeChecked();
      await choose(elsewhere, "Light");

      // Switching back loads the first officer's settings; a change there reaches the first browser on its next
      // page load (the background check), though its cookie copy still said Dark.
      await switchPersona(elsewhere, OFFICER);
      await expect.poll(() => background(elsewhere)).toBe(DARK);
      await openSettings(elsewhere);
      await choose(elsewhere, "System");
    } finally {
      await elsewhere.close();
    }

    await visit(page, "/library");
    await expect.poll(() => background(page)).toBe(LIGHT);
    await visit(page, "/settings");
    await expect(themeChoice(page, "System")).toBeChecked();

    // The other officer's choice stayed theirs.
    await signIn(page, OTHER_OFFICER);
    await openSettings(page);
    await expect(themeChoice(page, "Light")).toBeChecked();
  });
});

test.describe("colour schemes (#125)", () => {
  test.use({ colorScheme: "light" });
  test.afterEach(({ page }) => resetSettings(page, OFFICER));

  test("the sign-in page is Orange; a scheme chosen on Settings recolours every screen at once, in Light and Dark, and is still there after a reload", async ({
    page,
  }) => {
    await visit(page, "/sign-in");
    // The persona buttons are edged in Orange's deeper orange (its colour as text and lines).
    expect(
      await page
        .getByRole("button", { name: new RegExp(`^${OFFICER}`) })
        .evaluate((button) => getComputedStyle(button).borderTopColor),
    ).toBe(ORANGE_LINE);

    await signIn(page, OFFICER);
    await openSettings(page);
    await expect(schemeChoice(page, "Orange")).toBeChecked();
    expect(await primaryFill(page)).toBe(ORANGE);

    await savedAfter(page, () => schemeChoice(page, "Blue").check());
    expect(await primaryFill(page)).toBe(BLUE);
    await expect(page.getByRole("status", { name: "Settings updates" })).toBeEmpty();

    await visit(page, "/library");
    expect(await primaryFill(page)).toBe(BLUE);
    // Rendered by the server in the page's first byte, so a reload never paints Orange first.
    expect(await firstByte(page, "/library")).toMatch(/<html[^>]*data-color-scheme="blue"/);

    // Dark keeps the scheme, in its own lightened colours.
    await visit(page, "/settings");
    await choose(page, "Dark");
    expect(await primaryFill(page)).toBe(BLUE_DARK);
    await page.reload();
    await expect(schemeChoice(page, "Blue")).toBeChecked();
    await expect(themeChoice(page, "Dark")).toBeChecked();
    expect(await primaryFill(page)).toBe(BLUE_DARK);
  });
});

test.describe("the conversation's text size and font (#124)", () => {
  test.use({ colorScheme: "light" });
  test.afterEach(({ page }) => resetSettings(page, OFFICER));

  const sizeGroup = (page: Page) => page.getByRole("main").getByRole("group", { name: "Text size" });
  const preview = (page: Page) => page.getByRole("figure", { name: "Preview" }).locator("p");
  const serif = /^ui-serif, Georgia/;
  const hanken = /Hanken/i;

  /** Presses a size button on Settings and waits until plg-api has saved the new size. */
  async function press(page: Page, name: "Smaller" | "Larger" | "Reset") {
    await savedAfter(page, () => sizeGroup(page).getByRole("button", { name }).click());
  }

  test("set on Settings, they apply to the Ask conversation (code and SQL stay monospace), never the sidebar, and are still there after a reload", async ({
    page,
  }) => {
    await signIn(page, OFFICER);
    await openSettings(page);
    expect(await fontOf(preview(page))).toEqual({ size: "16px", family: expect.stringMatching(hanken) });

    await press(page, "Larger");
    await press(page, "Larger");
    await expect(sizeGroup(page).getByRole("status")).toHaveText("125%");
    expect((await fontOf(preview(page))).size).toBe("20px");
    await savedAfter(page, () => page.getByRole("radiogroup", { name: "Font" }).getByRole("radio", { name: "Serif" }).check());
    expect(await fontOf(preview(page))).toEqual({ size: "20px", family: expect.stringMatching(serif) });
    // The rest of Settings keeps its own text.
    expect(await fontOf(page.getByRole("heading", { name: "Conversation text" }))).toEqual({
      size: "18px",
      family: expect.stringMatching(hanken),
    });

    await page.getByRole("button", { name: "New conversation" }).click();
    await ask(page, DATA_QUESTION);
    const conversation = page.getByRole("region", { name: "Conversation" });
    for (const text of [
      conversation.locator("[data-bubble]").last(),
      conversation.getByRole("region", { name: "Answer" }).locator("p").first(),
      page.getByLabel("Your question"),
    ]) {
      expect(await fontOf(text)).toEqual({ size: "20px", family: expect.stringMatching(serif) });
    }
    await conversation.getByText("Show steps").click();
    expect(await fontOf(conversation.getByText("Show steps"))).toEqual({ size: "17.5px", family: expect.stringMatching(serif) });
    await conversation.getByText("Reasoning", { exact: true }).click();
    const sql = conversation.getByRole("figure", { name: "SQL" }).last().locator("code");
    expect(await fontOf(sql)).toEqual({ size: "17.5px", family: "monospace" });

    const sidebar = page.locator("#app-sidebar");
    expect(await fontOf(sidebar.getByRole("link", { name: "Library", exact: true }))).toEqual({
      size: "13px",
      family: expect.stringMatching(hanken),
    });
    expect((await fontOf(page.getByRole("heading", { name: "Ask the Super-Librarian" }))).size).toBe("24px");

    await page.reload();
    await page.waitForLoadState("networkidle");
    expect(await fontOf(page.getByLabel("Your question"))).toEqual({ size: "20px", family: expect.stringMatching(serif) });
    const reopened = page.getByRole("list", { name: "Earlier in this conversation" });
    expect(await fontOf(reopened.locator('[data-role="assistant"] p').last())).toEqual({
      size: "20px",
      family: expect.stringMatching(serif),
    });
    // Rendered by the server in the page's first byte, so a reload never paints the normal size first.
    const html = await firstByte(page, "/");
    expect(html).toMatch(/<div[^>]*data-chat-size="125"/);
    expect(html).toMatch(/<div[^>]*data-chat-font="serif"/);

    await visit(page, "/library");
    expect((await fontOf(page.getByRole("heading", { name: "Library", level: 1 }))).size).toBe("24px");
    expect((await fontOf(page.getByRole("tab").first())).family).toMatch(hanken);

    await visit(page, "/settings");
    await expect(sizeGroup(page).getByRole("status")).toHaveText("125%");
    await expect(page.getByRole("radiogroup", { name: "Font" }).getByRole("radio", { name: "Serif" })).toBeChecked();
    await press(page, "Reset");
    expect((await fontOf(preview(page))).size).toBe("16px");
  });
});

test.describe("hiding the sidebar (#126)", () => {
  test.use({ colorScheme: "light", viewport: { width: 1280, height: 800 } });
  test.afterEach(({ page }) => resetSettings(page, OFFICER));

  const sidebar = (page: Page) => page.locator("#app-sidebar");
  const showMenu = (page: Page) => page.getByRole("button", { name: "Show menu", exact: true });
  const hideMenu = (page: Page) => page.getByRole("button", { name: "Hide menu", exact: true });
  /** The shortcut's hint, as the officer's platform shows it. */
  const sidebarHint = /^(Ctrl B|⌘B)$/;

  /** How far the screen's centre is from the window's: 0 once it has the full width. */
  function offCentre(page: Page) {
    return page.locator("#content").evaluate((main) => {
      const box = main.getBoundingClientRect();
      return Math.abs(box.left + box.width / 2 - window.innerWidth / 2);
    });
  }

  test("Hide menu gives the screen the full width; still hidden after a reload, from the first byte, and in another browser; Show menu brings it back", async ({
    page,
    browser,
  }) => {
    await signIn(page, OFFICER);
    await expect(sidebar(page)).toBeVisible();
    expect(await offCentre(page)).toBeGreaterThan(100);
    await hideMenu(page).hover();
    await expect(page.getByRole("tooltip", { name: "Hide menu" }).locator("kbd")).toHaveText(sidebarHint);

    await savedAfter(page, () => hideMenu(page).click());

    await expect(sidebar(page)).toBeHidden();
    await expect(showMenu(page)).toBeFocused();
    await showMenu(page).hover();
    await expect(page.getByRole("tooltip", { name: "Show menu" }).locator("kbd")).toHaveText(sidebarHint);
    await expect(page.getByRole("button", { name: "Search", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "New conversation", exact: true })).toBeVisible();
    expect(await offCentre(page)).toBeLessThan(1);

    await page.reload();
    await expect(sidebar(page)).toBeHidden();
    await expect(showMenu(page)).toBeVisible();
    // Rendered by the server in the page's first byte, so a reload never shows the sidebar first.
    expect(await firstByte(page, "/library")).toMatch(/<div[^>]*id="app-sidebar"[^>]*\shidden=""/);

    // Another browser: hidden from the first paint; shown there, it is shown in the first one on its next load.
    const elsewhere = await browser.newPage({ colorScheme: "light", viewport: { width: 1280, height: 800 } });
    try {
      await signIn(elsewhere, OFFICER);
      await expect(sidebar(elsewhere)).toBeHidden();
      expect(await firstByte(elsewhere, "/")).toMatch(/<div[^>]*id="app-sidebar"[^>]*\shidden=""/);
      await savedAfter(elsewhere, () => showMenu(elsewhere).click());
      await expect(sidebar(elsewhere)).toBeVisible();
      await expect(hideMenu(elsewhere)).toBeFocused();
    } finally {
      await elsewhere.close();
    }

    await visit(page, "/library");
    await expect(sidebar(page)).toBeVisible();
    await expect(showMenu(page)).toHaveCount(0);
  });

  test("Ctrl/⌘B hides and shows it from anywhere; Ctrl/⌘K search opens while it is hidden", async ({ page }) => {
    await signIn(page, OFFICER);
    await page.getByLabel("Your question").focus();

    await savedAfter(page, () => page.keyboard.press("ControlOrMeta+b"));
    await expect(sidebar(page)).toBeHidden();
    await expect(showMenu(page)).toBeFocused();

    await page.getByLabel("Your question").focus();
    await page.keyboard.press("ControlOrMeta+k");
    const search = page.getByRole("dialog", { name: "Search" });
    await expect(search.getByRole("combobox", { name: "Search" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(search).toHaveCount(0);
    await expect(page.getByLabel("Your question")).toBeFocused();

    await savedAfter(page, () => page.keyboard.press("ControlOrMeta+b"));
    await expect(sidebar(page)).toBeVisible();
    await expect(hideMenu(page)).toBeFocused();
  });

  test("at the narrowest desktop width, Show menu and its neighbours keep clear of the screen; a phone still has its Menu drawer", async ({
    page,
  }) => {
    await signIn(page, OFFICER);
    await saveSettings(page, { sidebar: "hidden" });
    await page.setViewportSize({ width: 768, height: 800 });
    await visit(page, "/library");
    const heading = await page.getByRole("heading", { level: 1 }).boundingBox();
    for (const name of ["Show menu", "Search", "New conversation"]) {
      const button = await page.getByRole("button", { name, exact: true }).boundingBox();
      expect(button!.y + button!.height).toBeLessThan(heading!.y);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(showMenu(page)).toBeHidden();
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "Menu" });
    await expect(drawer.getByRole("navigation", { name: "Main" })).toBeVisible();
    await expect(drawer.getByRole("button", { name: "Hide menu" })).toHaveCount(0);
  });
});

test.describe("resizing the sidebar (#127)", () => {
  test.use({ colorScheme: "light", viewport: { width: 1280, height: 800 } });
  test.afterEach(({ page }) => resetSettings(page, OFFICER));

  const sidebar = (page: Page) => page.locator("#app-sidebar");
  const edge = (page: Page) => page.getByRole("separator", { name: "Resize menu" });
  const widthOf = (page: Page) => sidebar(page).evaluate((e) => e.getBoundingClientRect().width);
  /** The line drawn along the edge (its ::after), transparent until hovered, focused or dragged. */
  const line = (page: Page) => edge(page).evaluate((e) => getComputedStyle(e, "::after").backgroundColor);

  /** The settings saves the page sends from now on. */
  function saves(page: Page) {
    const sent: unknown[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/api/settings") && r.method() === "PATCH") sent.push(r.postDataJSON());
    });
    return sent;
  }

  test("dragging its edge resizes it within 14–28rem, the screen beside it reflowing; saved once, still that wide after a reload and from the first byte", async ({
    page,
  }) => {
    await signIn(page, OFFICER);
    expect(await widthOf(page)).toBe(272); // 17rem
    expect(await line(page)).toBe("rgba(0, 0, 0, 0)");
    await edge(page).hover();
    await expect.poll(() => line(page)).not.toBe("rgba(0, 0, 0, 0)");
    const sent = saves(page);

    const box = (await edge(page).boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 400, y, { steps: 8 }); // past 28rem
    expect(await widthOf(page)).toBe(448);
    await page.mouse.move(x - 200, y, { steps: 8 }); // short of 14rem
    expect(await widthOf(page)).toBe(224);
    const saved = page.waitForResponse((r) => r.url().endsWith("/api/settings") && r.request().method() === "PATCH");
    await page.mouse.move(x + 80, y, { steps: 4 });
    expect(sent).toEqual([]);
    await page.mouse.up();
    expect((await saved).ok()).toBe(true);

    expect(await widthOf(page)).toBe(352); // 22rem
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "22");
    expect(await page.locator("#content").evaluate((e) => e.getBoundingClientRect().left)).toBe(352);
    expect(sent).toEqual([{ sidebar_width: 22 }]);

    await page.reload();
    expect(await widthOf(page)).toBe(352);
    expect(await firstByte(page, "/library")).toContain("--sidebar-chosen-width:22rem");
  });

  test("its edge steps by keyboard, a double click puts it back to 17rem, and hiding the sidebar keeps the width for when it is shown", async ({
    page,
  }) => {
    await signIn(page, OFFICER);
    await edge(page).focus();
    await savedAfter(page, () => page.keyboard.press("ArrowRight"));
    await expect.poll(() => line(page)).not.toBe("rgba(0, 0, 0, 0)"); // focused by keyboard: the line shows too
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "17.5");
    await savedAfter(page, () => page.keyboard.press("End"));
    expect(await widthOf(page)).toBe(448);

    await savedAfter(page, () => edge(page).dblclick());
    expect(await widthOf(page)).toBe(272);

    await savedAfter(page, () => page.keyboard.press("PageUp")); // the edge still has focus: 19rem
    await savedAfter(page, () => page.getByRole("button", { name: "Hide menu", exact: true }).click());
    await expect(edge(page)).toHaveCount(0);
    await page.reload();
    await expect(edge(page)).toHaveCount(0);
    await savedAfter(page, () => page.getByRole("button", { name: "Show menu", exact: true }).click());
    expect(await widthOf(page)).toBe(304);
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "19");
  });

  test("a phone's drawer is as ever, whatever width was saved on a desktop", async ({ page }) => {
    await signIn(page, OFFICER);
    await saveSettings(page, { sidebar_width: 26 });
    await page.setViewportSize({ width: 390, height: 844 });
    await visit(page, "/library");
    await expect(edge(page)).toBeHidden();

    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Menu" })).toBeVisible();
    expect(await widthOf(page)).toBe(272);
    await expect(edge(page)).toHaveCount(0);
  });
});

test.describe("folding the sidebar's sections (#128)", () => {
  test.use({ colorScheme: "light", viewport: { width: 1280, height: 800 } });
  test.afterEach(({ page }) => resetSettings(page, OFFICER));

  const conversations = (page: Page) => page.getByRole("navigation", { name: "Conversations" });
  const groupsToggle = (page: Page) => conversations(page).getByRole("button", { name: "Groups", exact: true });
  const recentToggle = (page: Page) =>
    conversations(page).getByRole("button", { name: /^Recent conversations, \d+ conversations?$/ });
  /** What Recent's heading folds (its list, or "No conversations yet." on a fresh server). */
  const recent = (page: Page) => page.locator("#recent-conversations");
  /** A fold button, as the server renders it: folded, the heading's name inside it. */
  const foldedInHtml = (name: string) => new RegExp(`<button[^>]*aria-expanded="false"[^>]*>(?:(?!</button>)[\\s\\S])*>${name}<`);

  test("Groups and Recent conversations fold from their headings, saved together; still folded after a reload, from the first byte, and in another browser", async ({
    page,
    browser,
  }) => {
    await signIn(page, OFFICER);
    await visit(page, "/library");
    await expect(groupsToggle(page)).toHaveAttribute("aria-expanded", "true");
    await expect(conversations(page).getByRole("button", { name: "New group" })).toBeVisible();
    await expect(recentToggle(page)).toHaveAttribute("aria-expanded", "true");
    await expect(recent(page)).toBeVisible();
    const saves: unknown[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/api/settings") && r.method() === "PATCH") saves.push(r.postDataJSON());
    });

    // Recent first: it is among the groups (#130), so folding Groups folds it away too.
    await savedAfter(page, async () => {
      await recentToggle(page).focus();
      await page.keyboard.press("Enter");
      await expect(recent(page)).toHaveCount(0);
      await groupsToggle(page).click();
    });

    expect(saves).toEqual([{ folded_sections: ["groups", "recent"] }]);
    await expect(groupsToggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(conversations(page).getByRole("button", { name: "New group" })).toHaveCount(0);
    await expect(recentToggle(page)).toHaveCount(0);

    await page.reload();
    await expect(groupsToggle(page)).toHaveAttribute("aria-expanded", "false");
    // Rendered by the server in the page's first byte, so a reload never shows it unfolded first.
    expect(await firstByte(page, "/library")).toMatch(foldedInHtml("Groups"));

    // Another browser: folded from the first paint; Groups unfolded there shows Recent still folded, from the first
    // byte too; Recent unfolded there is unfolded in the first one on its next load.
    const elsewhere = await browser.newPage({ colorScheme: "light", viewport: { width: 1280, height: 800 } });
    try {
      await signIn(elsewhere, OFFICER);
      await expect(groupsToggle(elsewhere)).toHaveAttribute("aria-expanded", "false");
      await savedAfter(elsewhere, () => groupsToggle(elsewhere).click());
      await expect(recentToggle(elsewhere)).toHaveAttribute("aria-expanded", "false");
      expect(await firstByte(elsewhere, "/library")).toMatch(foldedInHtml("Recent conversations"));
      await savedAfter(elsewhere, () => recentToggle(elsewhere).click());
      await expect(recent(elsewhere)).toBeVisible();
    } finally {
      await elsewhere.close();
    }

    await visit(page, "/library");
    await expect(groupsToggle(page)).toHaveAttribute("aria-expanded", "true");
    await expect(recentToggle(page)).toHaveAttribute("aria-expanded", "true");
  });

  test("Workspace folds with a letter waiting: its heading counts the approvals in red, named and hinted alike; folded in another browser too (#129)", async ({
    page,
    browser,
  }) => {
    await signIn(page, OFFICER);
    await expect(page.getByRole("link", { name: "Ask", exact: true })).toHaveCount(0);
    await askInNewConversation(page, REMINDER_GOLDEN_LEAF);
    await expect(answer(page)).toContainText("It waits for your approval.");
    const waiting = await pendingApprovals(page);
    const words = waitingWords(waiting);
    const main = page.getByRole("navigation", { name: "Main" });
    await expect(main.getByRole("link", { name: /^Approvals/ })).toContainText(String(waiting)); // unfolded: on Approvals
    const workspace = main.getByRole("button", { name: /^Workspace/ });
    await expect(workspace).toHaveAccessibleName("Workspace");

    await savedAfter(page, () => workspace.click());

    await expect(workspace).toHaveAttribute("aria-expanded", "false");
    await expect(main.getByRole("link")).toHaveCount(0);
    await expect(workspace).toHaveAccessibleName(`Workspace, ${words}`);
    const count = workspace.getByText(String(waiting), { exact: true });
    await expect(count).toBeVisible();
    expect(await count.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(RED);
    // Its words show while the pointer is on the heading (still there after the click), not once it leaves.
    const tip = page.getByRole("tooltip", { name: words });
    await page.getByRole("main").hover();
    await expect(tip).toBeHidden();
    await count.hover();
    await expect(tip).toBeVisible();
    await expect(tip).toHaveText(words);
    // Escape hides them (WCAG 1.4.13) while the pointer stays on the heading; leaving and coming back shows them again.
    await page.keyboard.press("Escape");
    await expect(tip).toBeHidden();
    await workspace.hover({ position: { x: 24, y: 8 } });
    await expect(tip).toBeHidden();
    await page.getByRole("main").hover();
    await count.hover();
    await expect(tip).toBeVisible();

    // Another browser: folded from its first paint, the count on the heading.
    const elsewhere = await browser.newPage({ colorScheme: "light", viewport: { width: 1280, height: 800 } });
    try {
      await signIn(elsewhere, OFFICER);
      const there = elsewhere.getByRole("navigation", { name: "Main" }).getByRole("button", { name: /^Workspace/ });
      await expect(there).toHaveAttribute("aria-expanded", "false");
      await expect(there).toHaveAccessibleName(`Workspace, ${words}`);
      await expect(there.getByText(String(waiting), { exact: true })).toBeVisible();
    } finally {
      await elsewhere.close();
    }
  });
});

test.describe("the compact sidebar", () => {
  for (const [label, viewport] of [
    ["on a desktop", { width: 1280, height: 800 }],
    ["in the phone drawer", { width: 390, height: 844 }],
  ] as const) {
    test(`its text is 13px, badges and hints 12px, ${label}`, async ({ page }) => {
      await signIn(page, OFFICER);
      await page.setViewportSize(viewport);
      if (viewport.width < 768) await page.getByRole("button", { name: "Menu", exact: true }).click();
      const sidebar = page.locator("#app-sidebar");
      const size = (locator: ReturnType<Page["locator"]>) => locator.evaluate((e) => getComputedStyle(e).fontSize);

      expect(await size(sidebar.getByRole("link", { name: "Library", exact: true }))).toBe("13px");
      expect(await size(sidebar.getByRole("heading", { name: "Groups" }))).toBe("13px");
      expect(await size(sidebar.getByRole("button", { name: "Search", exact: true }))).toBe("13px");
      expect(await size(sidebar.getByRole("button", { name: "New conversation" }))).toBe("13px");
      expect(await size(sidebar.getByText(`Signed in as ${OFFICER}`))).toBe("13px");
      expect(await size(sidebar.getByRole("button", { name: "Search", exact: true }).locator("kbd"))).toBe("12px");
      await expect(sidebar.getByRole("link", { name: "Settings", exact: true })).toBeVisible();
      await expect(sidebar.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    });
  }
});

test.describe("before any script runs", () => {
  test.use({ javaScriptEnabled: false });

  test.describe("on a dark OS", () => {
    test.use({ colorScheme: "dark" });

    test("the first paint is dark", async ({ page }) => {
      await page.goto("/sign-in");
      expect(await background(page)).toBe(DARK);
    });
  });

  test.describe("on a light OS", () => {
    test.use({ colorScheme: "light" });

    test("the first paint uses the cookie copy of the officer's settings", async ({ page, context, baseURL }) => {
      await context.addCookies([
        { name: "plg_user", value: staffId(OFFICER), url: baseURL },
        { name: "plg_settings", value: encodeURIComponent(JSON.stringify({ theme: "dark" })), url: baseURL },
      ]);
      await page.goto("/library");
      expect(await background(page)).toBe(DARK);
    });

    test("the Ask conversation's first paint has the cookie copy's text size and font (#124)", async ({
      page,
      context,
      baseURL,
    }) => {
      const settings = { theme: "system", chat_text_size: 150, chat_font: "mono" };
      await context.addCookies([
        { name: "plg_user", value: staffId(OFFICER), url: baseURL },
        { name: "plg_settings", value: encodeURIComponent(JSON.stringify(settings)), url: baseURL },
      ]);
      await page.goto("/");
      expect(await fontOf(page.getByLabel("Your question"))).toEqual({
        size: "24px",
        family: expect.stringMatching(/^ui-monospace/),
      });
      expect((await fontOf(page.locator("#app-sidebar").getByRole("link", { name: "Library", exact: true }))).size).toBe(
        "13px",
      );
    });

    test("the first paint has the cookie copy's colour scheme (#125)", async ({ page, context, baseURL }) => {
      await context.addCookies([
        { name: "plg_user", value: staffId(OFFICER), url: baseURL },
        { name: "plg_settings", value: encodeURIComponent(JSON.stringify({ color_scheme: "violet" })), url: baseURL },
      ]);
      await page.goto("/library");
      expect(await primaryFill(page)).toBe(VIOLET);
    });

    test("the first paint has the sidebar the cookie copy hid (#126)", async ({ page, context, baseURL }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await context.addCookies([
        { name: "plg_user", value: staffId(OFFICER), url: baseURL },
        { name: "plg_settings", value: encodeURIComponent(JSON.stringify({ sidebar: "hidden" })), url: baseURL },
      ]);
      await page.goto("/library");
      await expect(page.locator("#app-sidebar")).toBeHidden();
      await expect(page.getByRole("button", { name: "Show menu", exact: true })).toBeVisible();
    });

    test("a choice saved in the retired per-browser theme cookie is not carried over", async ({ page, context, baseURL }) => {
      await context.addCookies([
        { name: "plg_user", value: staffId(OFFICER), url: baseURL },
        { name: "plg_theme", value: "dark", url: baseURL },
      ]);
      await page.goto("/library");
      expect(await background(page)).toBe(LIGHT);
    });
  });
});
