import { expect, test, type Page } from "@playwright/test";
import { OFFICER, OTHER_OFFICER, resetSettings, signIn, staffId, visit } from "./helpers";

/** The page background each theme paints (globals.css --color-bg). */
const LIGHT = "rgb(255, 255, 255)";
const DARK = "rgb(21, 24, 27)";

function background(page: Page) {
  return page.evaluate(() => getComputedStyle(document.body).backgroundColor);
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
  const saved = page.waitForResponse((r) => r.url().endsWith("/api/settings") && r.request().method() === "PATCH");
  await themeChoice(page, name).check();
  expect((await saved).ok()).toBe(true);
}

/** Signs out with the footer's button (the sign-in page then follows the light OS: the cookie copy is cleared) and
 * signs in as another persona on the sign-in page. */
async function switchPersona(page: Page, name: string) {
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect.poll(() => background(page)).toBe(LIGHT);
  await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole("heading", { name: "Ask the Super-Librarian" })).toBeVisible();
  await page.waitForLoadState("networkidle");
}

/** The first byte of a page as the server renders it for this browser (its cookies). */
async function firstByte(page: Page, path: string) {
  return (await page.request.get(path)).text();
}

test.describe("with no saved choice", () => {
  for (const [colorScheme, expected] of [
    ["light", LIGHT],
    ["dark", DARK],
  ] as const) {
    test.describe(`on a ${colorScheme} OS`, () => {
      test.use({ colorScheme });

      test(`the app is ${colorScheme}`, async ({ page }) => {
        await signIn(page, OFFICER);
        await openSettings(page);
        await expect(themeChoice(page, "System")).toBeChecked();
        expect(await background(page)).toBe(expected);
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
      expect(await size(sidebar.locator("kbd"))).toBe("12px");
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
