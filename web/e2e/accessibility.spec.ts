import { expect, test } from "@playwright/test";
import {
  DATA_QUESTION,
  FIRST_OPEN,
  INBOX_QUESTION,
  QUESTION,
  REMINDER_GOLDEN_LEAF,
  UPLOAD_NOTE,
  answer,
  ask,
  attach,
  askInNewConversation,
  layoutProblems,
  marker,
  openConversation,
  OFFICER,
  pendingApprovals,
  resetSettings,
  saveSettings,
  savedAfter,
  sourcesPanel,
  visit,
  seriousViolations,
  signIn,
  waitingWords,
} from "./helpers";

/**
 * Zero serious or critical WCAG 2.1 A/AA violations (axe) on every screen, in the states officers see, in both
 * themes: the OS preference is emulated and, with no saved choice, the app follows it, in the default Orange colour
 * scheme (#125).
 */
for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`${colorScheme} theme`, () => {
    test.use({ colorScheme });

    test("sign-in screen", async ({ page }) => {
      await visit(page, "/sign-in");
      await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-color-scheme", "orange");
      expect(await seriousViolations(page)).toEqual([]);
    });

    test("ask screen: the welcome, a cited answer with its source open, then the conversation history", async ({ page }) => {
      await signIn(page, OFFICER);
      await expect(page.getByRole("list", { name: "Starter prompts" })).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-color-scheme", "orange");
      expect(await seriousViolations(page)).toEqual([]);

      await askInNewConversation(page, QUESTION);
      await marker(answer(page), 1).click();
      const chip = sourcesPanel(page).getByRole("listitem").first();
      await chip.getByText("Quote").click();
      await chip.getByRole("button", { name: "Open source" }).click();
      await expect(chip.locator("mark")).toBeVisible(FIRST_OPEN);
      expect(await seriousViolations(page)).toEqual([]);

      await visit(page, "/"); // the same tab: it reopens the conversation
      await expect(page.getByRole("list", { name: "Earlier in this conversation" })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
    });

    test.describe("at the largest conversation text (#124)", () => {
      test.afterEach(({ page }) => resetSettings(page, OFFICER));

      test("ask screen on a phone at 150%: the welcome, a cited answer with its source open, a data answer's steps, a draft letter; nothing overlaps or is cut off", async ({
        page,
      }) => {
        await signIn(page, OFFICER);
        await saveSettings(page, { chat_text_size: 150, chat_font: "rounded" });
        await page.setViewportSize({ width: 390, height: 844 });
        await visit(page, "/");
        const askScreen = page.getByRole("region", { name: "Conversation" }).locator("xpath=..");
        const fits = async () => {
          // At the end of the conversation, where the composer sits in its own place (higher up it floats over the
          // conversation scrolling behind it, by design).
          await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
          expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
          expect(await layoutProblems(askScreen)).toEqual([]);
          expect(await seriousViolations(page)).toEqual([]);
        };
        await expect(page.getByRole("list", { name: "Starter prompts" })).toBeVisible();
        expect(await page.getByLabel("Your question").evaluate((e) => getComputedStyle(e).fontSize)).toBe("24px");
        await fits();

        await ask(page, QUESTION);
        await page.getByRole("region", { name: "Conversation" }).getByText("Show steps").click();
        await fits();

        // The sources panel: a bottom sheet over the conversation, its own content fitting inside it.
        await marker(answer(page), 1).click();
        const chip = sourcesPanel(page).getByRole("listitem").first();
        await chip.getByText("Quote").click();
        await chip.getByRole("button", { name: "Open source" }).click();
        await expect(chip.locator("mark")).toBeVisible(FIRST_OPEN);
        // From its top, where its sticky header sits in its own place (lower down the sources scroll behind it).
        await sourcesPanel(page).evaluate((panel) => panel.scrollTo(0, 0));
        expect(await layoutProblems(sourcesPanel(page))).toEqual([]);
        await expect(sourcesPanel(page).getByRole("button", { name: "Close sources" })).toBeInViewport();
        expect(await seriousViolations(page)).toEqual([]);
        await sourcesPanel(page).getByRole("button", { name: "Close sources" }).click();

        // A data answer's Show steps: the queries' SQL, the result table (it scrolls sideways in its own box).
        await ask(page, DATA_QUESTION);
        const conversation = page.getByRole("region", { name: "Conversation" });
        await conversation.getByText("Show steps").click();
        await conversation.getByText("Reasoning", { exact: true }).click();
        await expect(conversation.getByRole("figure", { name: "SQL" }).last()).toBeVisible();
        await fits();

        await ask(page, REMINDER_GOLDEN_LEAF);
        await expect(answer(page).getByRole("button", { name: "Approve and send" })).toBeVisible();
        // The letter keeps its own size: its frame isn't scaled.
        expect(await answer(page).locator("iframe").first().evaluate((e) => getComputedStyle(e).height)).toBe("416px");
        await fits();
      });
    });

    test("search dialog with results, also from the phone drawer (#107)", async ({ page }) => {
      await signIn(page, OFFICER);
      await askInNewConversation(page, QUESTION);
      await page.keyboard.press("Control+K");
      const dialog = page.getByRole("dialog", { name: "Search", exact: true });
      await page.keyboard.type("letter");
      await expect(dialog.getByRole("option").first()).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await page.keyboard.press("Escape");

      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: "Menu" }).click();
      await page.getByRole("button", { name: "Search", exact: true }).click();
      await expect(dialog.getByRole("combobox")).toBeFocused();
      await page.keyboard.type("letter");
      await expect(dialog.getByRole("option").first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
      expect(await seriousViolations(page)).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("button", { name: "Menu" })).toBeFocused();
    });

    test("search dialog with an approval result, then Approvals opened at it (#109)", async ({ page }) => {
      await signIn(page, OFFICER);
      await askInNewConversation(page, REMINDER_GOLDEN_LEAF);
      await page.keyboard.press("Control+K");
      const dialog = page.getByRole("dialog", { name: "Search", exact: true });
      await page.keyboard.type("bayshore");
      const approval = dialog.getByRole("group", { name: "Approvals" }).getByRole("option").first();
      await expect(approval).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await approval.click();
      await expect(page.locator("li[data-found]")).toBeFocused();
      expect(await seriousViolations(page)).toEqual([]);
    });

    test("ask screen: the composer with attached files, one refused (#103)", async ({ page }) => {
      await signIn(page, OFFICER);
      await page.getByRole("button", { name: "New conversation" }).click();
      await attach(page, UPLOAD_NOTE);
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Attach files" }).click();
      await (await chooser).setFiles({ name: "budget.xlsx", mimeType: "application/octet-stream", buffer: Buffer.from("PK") });
      const refused = page.getByRole("list", { name: "Attached files" }).getByRole("listitem").filter({ hasText: "budget.xlsx" });
      await expect(refused.getByRole("alert")).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);

      await page.setViewportSize({ width: 390, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
      expect(await seriousViolations(page)).toEqual([]);
    });

    test("ask screen: a flagged document and a draft letter", async ({ page }) => {
      await signIn(page, OFFICER);
      await askInNewConversation(page, INBOX_QUESTION);
      await expect(answer(page).getByRole("alert")).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);

      await askInNewConversation(page, REMINDER_GOLDEN_LEAF);
      await expect(answer(page)).toContainText("It waits for your approval.");
      // The in-chat approval card, with its letter preview and decision controls.
      await expect(answer(page).getByRole("button", { name: "Approve and send" })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
    });

    test("approvals inbox with a pending letter", async ({ page }) => {
      await signIn(page, OFFICER);
      await askInNewConversation(page, REMINDER_GOLDEN_LEAF);
      await visit(page, "/approvals");
      await expect(page.getByRole("list", { name: "Pending approvals" })).toBeVisible();
      // The detail view too: preview, slot table and decision controls.
      await page.getByRole("list", { name: "Pending approvals" }).getByRole("button", { name: /Golden Leaf/ }).first().click();
      await expect(page.getByRole("button", { name: "Approve and send" }).first()).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
    });

    for (const [path, heading] of [
      ["/memory", "What I remember about you"],
      ["/tasks", "My tasks"],
      ["/doc-check", "Document check"],
      ["/library", "Library"],
    ] as const) {
      test(`${heading} screen`, async ({ page }) => {
        await signIn(page, OFFICER);
        await visit(page, path);
        await expect(page.getByRole("heading", { level: 1 })).toContainText(heading);
        expect(await seriousViolations(page)).toEqual([]);
      });
    }

    test("a result card's table scrolls inside the card on a phone", async ({ page }) => {
      await signIn(page, OFFICER);
      await page.setViewportSize({ width: 390, height: 844 });
      await visit(page, "/tasks");
      const table = page.getByRole("region", { name: "Ranked tasks" });
      await expect(table).toBeVisible();
      const { scrolls, pageOverflows } = await table.evaluate((el) => ({
        scrolls: el.scrollWidth > el.clientWidth,
        pageOverflows: document.documentElement.scrollWidth > window.innerWidth,
      }));
      expect(scrolls).toBe(true);
      expect(pageOverflows).toBe(false);
      expect(await seriousViolations(page)).toEqual([]);
    });

    test("the approvals inbox and an opened letter fit a phone", async ({ page }) => {
      await signIn(page, OFFICER);
      await askInNewConversation(page, REMINDER_GOLDEN_LEAF);
      await page.setViewportSize({ width: 390, height: 844 });
      await visit(page, "/approvals");
      await page.getByRole("list", { name: "Pending approvals" }).getByRole("button", { name: /Golden Leaf/ }).first().click();
      await page.getByRole("button", { name: "Edit slots" }).first().click();
      await expect(page.getByRole("button", { name: "Send edited letter" }).first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
      expect(await seriousViolations(page)).toEqual([]);

      await visit(page, "/memory");
      await expect(page.getByRole("heading", { level: 1 })).toContainText("What I remember about you");
      expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
      expect(await seriousViolations(page)).toEqual([]);
    });

    test("the Library (also My documents), Tasks and Document check screens fit a phone", async ({ page }) => {
      await signIn(page, OFFICER);
      await page.setViewportSize({ width: 390, height: 844 });
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

      await visit(page, "/library");
      const categories = page.getByRole("list", { name: "Document categories" });
      await categories.getByRole("button").first().click();
      await expect(categories.getByRole("region").first()).toBeVisible();
      expect(await fits()).toBe(true);
      expect(await seriousViolations(page)).toEqual([]);
      await page.getByRole("tab", { name: "Audit findings" }).click();
      await expect(page.getByRole("tabpanel")).not.toContainText("Loading");
      expect(await fits()).toBe(true);
      expect(await seriousViolations(page)).toEqual([]);

      // My documents (#106), with an upload in it: the card, its rename field and its delete confirmation.
      const name = `axe-${colorScheme}-${Date.now()}.txt`;
      const added = await page.request.post(`/api/uploads?${new URLSearchParams({ filename: name })}`, {
        headers: { "Content-Type": "application/octet-stream" },
        data: Buffer.from(`Notes for the ${colorScheme} accessibility check.\n`),
      });
      expect(added.status()).toBe(201);
      await page.getByRole("tab", { name: "My documents" }).click();
      const upload = page.getByRole("article", { name });
      await expect(upload).toBeVisible();
      await expect(page.getByRole("meter")).toBeVisible();
      expect(await fits()).toBe(true);
      expect(await seriousViolations(page)).toEqual([]);
      await upload.getByRole("button", { name: `Rename ${name}` }).click();
      await expect(upload.getByRole("textbox", { name: "Name" })).toBeFocused();
      expect(await fits()).toBe(true);
      expect(await seriousViolations(page)).toEqual([]);
      await page.keyboard.press("Escape");
      await upload.getByRole("button", { name: `Delete ${name}` }).click();
      await expect(upload.getByRole("group", { name: `Delete ${name}?` })).toBeVisible();
      expect(await fits()).toBe(true);
      expect(await seriousViolations(page)).toEqual([]);
      await upload.getByRole("button", { name: "Delete", exact: true }).click();
      await expect(upload).toHaveCount(0, FIRST_OPEN); // the dev server may compile the route on first use

      await visit(page, "/tasks");
      await expect(page.getByRole("table", { name: "Ranked tasks" })).toBeVisible();
      expect(await fits()).toBe(true);

      await visit(page, "/doc-check");
      await expect(page.getByRole("table", { name: "Applications" })).toBeVisible();
      expect(await fits()).toBe(true);
      expect(await seriousViolations(page)).toEqual([]);
    });

    test("a conversation's menu, its rename field and delete confirmation, also in the phone drawer", async ({ page }) => {
      await signIn(page, OFFICER);
      await askInNewConversation(page, QUESTION);
      const options = openConversation(page).getByRole("button", { name: `Options for ${QUESTION}` });

      await options.click();
      await expect(page.getByRole("menu", { name: QUESTION })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await page.getByRole("menuitem", { name: "Rename" }).click();
      await expect(page.getByRole("textbox", { name: "Conversation title" })).toBeFocused();
      expect(await seriousViolations(page)).toEqual([]);
      await page.keyboard.press("Escape");

      await options.click();
      await page.getByRole("menuitem", { name: "Delete" }).click();
      const confirm = page.getByRole("group", { name: `Delete ${QUESTION}?` });
      await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
      expect(await seriousViolations(page)).toEqual([]);
      await confirm.getByRole("button", { name: "Cancel" }).click();

      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: "Menu", exact: true }).click();
      const drawer = page.getByRole("dialog", { name: "Menu" });
      await openConversation(page).getByRole("button", { name: `Options for ${QUESTION}` }).click();
      await expect(drawer.getByRole("menu", { name: QUESTION })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(drawer.getByRole("menu")).toHaveCount(0);
      await expect(drawer).toBeVisible();
    });

    test("conversation groups: new group, group menu, rename, delete confirmation, Move to group…, also in the drawer", async ({
      page,
    }) => {
      await signIn(page, OFFICER);
      await askInNewConversation(page, QUESTION);
      const conversations = page.getByRole("navigation", { name: "Conversations" });
      const name = `Axe group ${colorScheme} ${Date.now()}`;

      await conversations.getByRole("button", { name: "New group" }).click();
      await expect(conversations.getByRole("textbox", { name: "Group name" })).toBeFocused();
      expect(await seriousViolations(page)).toEqual([]);
      await page.keyboard.type(name);
      await page.keyboard.press("Enter");

      const options = conversations.getByRole("button", { name: `Options for group ${name}` });
      await options.click();
      await expect(page.getByRole("menu", { name: `Group ${name}` })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await page.getByRole("menuitem", { name: "Rename group" }).click();
      await expect(conversations.getByRole("textbox", { name: "Group name" })).toBeFocused();
      expect(await seriousViolations(page)).toEqual([]);
      await page.keyboard.press("Escape");

      await openConversation(page).getByRole("button", { name: `Options for ${QUESTION}` }).click();
      await page.getByRole("menuitem", { name: "Move to group…" }).click();
      await expect(page.getByRole("menu", { name: `Move ${QUESTION} to` })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await page.getByRole("menuitemradio", { name, exact: true }).click();
      await expect(conversations.getByRole("list", { name, exact: true })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);

      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: "Menu", exact: true }).click();
      const drawer = page.getByRole("dialog", { name: "Menu" });
      await openConversation(page).getByRole("button", { name: `Options for ${QUESTION}` }).click();
      await drawer.getByRole("menuitem", { name: "Move to group…" }).click();
      await expect(drawer.getByRole("menu", { name: `Move ${QUESTION} to` })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(drawer.getByRole("menu")).toHaveCount(0);
      await expect(drawer).toBeVisible();

      await drawer.getByRole("button", { name: `Options for group ${name}` }).click();
      await drawer.getByRole("menuitem", { name: "Delete group" }).click();
      const confirm = drawer.getByRole("group", { name: `Delete group ${name}?` });
      await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
      expect(await seriousViolations(page)).toEqual([]);
      await confirm.getByRole("button", { name: "Delete group" }).click(); // leave the shared server as found
      await expect(drawer.getByRole("list", { name, exact: true })).toHaveCount(0);
    });

    test("Recent conversations among the groups with its menu open, also in the drawer (#130)", async ({ page }) => {
      await signIn(page, OFFICER);
      const name = `Axe recent ${colorScheme} ${Date.now()}`;
      const created = await page.request.post("/api/groups", { data: { name } });
      expect(created.ok()).toBe(true);
      const { group_id } = (await created.json()) as { group_id: string };
      try {
        await visit(page, "/library");
        const conversations = page.getByRole("navigation", { name: "Conversations" });
        await conversations.getByRole("button", { name: "Options for Recent conversations" }).click();
        await expect(page.getByRole("menu", { name: "Recent conversations" }).getByRole("menuitem", { name: "Move up" })).toBeFocused();
        expect(await seriousViolations(page)).toEqual([]);
        await page.keyboard.press("Escape");

        await page.setViewportSize({ width: 390, height: 844 });
        await page.getByRole("button", { name: "Menu", exact: true }).click();
        const drawer = page.getByRole("dialog", { name: "Menu" });
        await drawer.getByRole("button", { name: "Options for Recent conversations" }).click();
        await expect(drawer.getByRole("menu", { name: "Recent conversations" })).toBeVisible();
        expect(await seriousViolations(page)).toEqual([]);
        await page.keyboard.press("Escape");
        await expect(drawer.getByRole("button", { name: "Options for Recent conversations" })).toBeFocused();
      } finally {
        await page.request.delete(`/api/groups/${group_id}`); // leave the shared server as found
      }
    });

    test("the Pinned section with a pinned conversation and group, also in the drawer (#102)", async ({ page }) => {
      await signIn(page, OFFICER);
      await askInNewConversation(page, QUESTION);
      const conversations = page.getByRole("navigation", { name: "Conversations" });
      const pinned = conversations.getByRole("list", { name: "Pinned" });
      const name = `Axe pinned ${colorScheme} ${Date.now()}`;
      await conversations.getByRole("button", { name: "New group" }).click();
      await page.keyboard.type(name);
      await page.keyboard.press("Enter");

      await conversations.getByRole("button", { name: `Options for group ${name}` }).click();
      await page.getByRole("menuitem", { name: "Pin group" }).click();
      // Pinning moves the focus to the group's Options in Pinned: wait for it, or it would close the next menu.
      await expect(pinned.getByRole("button", { name: `Options for group ${name}` })).toBeFocused();
      await openConversation(page).getByRole("button", { name: `Options for ${QUESTION}` }).click();
      await page.getByRole("menuitem", { name: "Pin", exact: true }).click();
      await expect(pinned.getByRole("button", { name: `Options for ${QUESTION}` }).first()).toBeFocused();
      expect(await seriousViolations(page)).toEqual([]);
      await pinned.getByRole("button", { name: `Options for group ${name}` }).click();
      await expect(page.getByRole("menuitem", { name: "Unpin group" })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await page.keyboard.press("Escape");

      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: "Menu", exact: true }).click();
      const drawer = page.getByRole("dialog", { name: "Menu" });
      await expect(drawer.getByRole("list", { name: "Pinned" })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);

      // Leave the shared server as found. Each (un)pin moves the focus to the item in its new place: wait for it, or
      // it would close the next menu.
      const updates = page.getByRole("status", { name: "Conversation updates" });
      await drawer.getByRole("list", { name: "Pinned" }).getByRole("button", { name: `Options for ${QUESTION}` }).first().click();
      await drawer.getByRole("menuitem", { name: "Unpin" }).click();
      await expect(updates).toHaveText(`Unpinned ${QUESTION}`);
      await expect(drawer.getByRole("button", { name: `Options for ${QUESTION}` }).first()).toBeFocused();
      await drawer.getByRole("button", { name: `Options for group ${name}` }).click();
      await drawer.getByRole("menuitem", { name: "Unpin group" }).click();
      await expect(updates).toHaveText(`Unpinned group ${name}`);
      await expect(drawer.getByRole("button", { name: `Options for group ${name}` })).toBeFocused();
      await drawer.getByRole("button", { name: `Options for group ${name}` }).click();
      await drawer.getByRole("menuitem", { name: "Delete group" }).click();
      await drawer.getByRole("group", { name: `Delete group ${name}?` }).getByRole("button", { name: "Delete group" }).click();
      await expect(drawer.getByRole("list", { name, exact: true })).toHaveCount(0);
    });

    test("Workspace folded with a letter waiting, its count's words shown, also in the drawer (#129)", async ({ page }) => {
      await signIn(page, OFFICER);
      try {
        if ((await pendingApprovals(page)) === 0) {
          await askInNewConversation(page, REMINDER_GOLDEN_LEAF);
          await expect(answer(page)).toContainText("It waits for your approval.");
        }
        const words = waitingWords(await pendingApprovals(page));
        await saveSettings(page, { folded_sections: ["workspace"] });
        await visit(page, "/library");
        const workspace = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: `Workspace, ${words}` });
        await expect(workspace).toHaveAttribute("aria-expanded", "false");
        await workspace.hover();
        await expect(page.getByRole("tooltip", { name: words })).toBeVisible();
        expect(await seriousViolations(page)).toEqual([]);

        await page.setViewportSize({ width: 390, height: 844 });
        await page.getByRole("button", { name: "Menu", exact: true }).click();
        const drawer = page.getByRole("dialog", { name: "Menu" });
        await expect(drawer.getByRole("button", { name: `Workspace, ${words}` })).toHaveAttribute("aria-expanded", "false");
        expect(await seriousViolations(page)).toEqual([]);
      } finally {
        await resetSettings(page, OFFICER);
      }
    });

    test("the sidebar's sections and a group folded, also in the drawer (#128)", async ({ page }) => {
      await signIn(page, OFFICER);
      const name = `Axe folded ${colorScheme} ${Date.now()}`;
      const created = await page.request.post("/api/groups", { data: { name } });
      expect(created.ok()).toBe(true);
      const { group_id } = (await created.json()) as { group_id: string };
      try {
        // A pinned group (so Pinned shows), itself folded, with Recent conversations folded among the groups (#130).
        expect((await page.request.put(`/api/groups/${group_id}/pin`, { data: { pinned: true } })).ok()).toBe(true);
        await saveSettings(page, { folded_sections: ["recent"], folded_groups: [group_id] });
        await visit(page, "/library");
        const conversations = page.getByRole("navigation", { name: "Conversations" });
        await expect(conversations.getByRole("button", { name: `${name}, 0 conversations` })).toHaveAttribute("aria-expanded", "false");
        await conversations.getByRole("button", { name: /^Recent conversations, / }).focus();
        await expect(conversations.getByRole("button", { name: /^Recent conversations, / })).toHaveAttribute("aria-expanded", "false");
        expect(await seriousViolations(page)).toEqual([]);

        // Groups folded, Recent with it.
        await savedAfter(page, () => conversations.getByRole("button", { name: "Groups", exact: true }).click());
        await expect(conversations.getByRole("button", { name: "Groups", exact: true })).toHaveAttribute("aria-expanded", "false");
        await expect(conversations.getByRole("button", { name: /^Recent conversations, / })).toHaveCount(0);
        expect(await seriousViolations(page)).toEqual([]);

        // Pinned folded too: only the headings.
        await savedAfter(page, () => conversations.getByRole("button", { name: "Pinned", exact: true }).click());
        await expect(conversations.getByRole("list", { name: "Pinned" })).toHaveCount(0);
        expect(await seriousViolations(page)).toEqual([]);

        await page.setViewportSize({ width: 390, height: 844 });
        await page.getByRole("button", { name: "Menu", exact: true }).click();
        const drawer = page.getByRole("dialog", { name: "Menu" });
        await expect(drawer.getByRole("button", { name: "Pinned", exact: true })).toHaveAttribute("aria-expanded", "false");
        expect(await seriousViolations(page)).toEqual([]);
        await savedAfter(page, () => drawer.getByRole("button", { name: "Pinned", exact: true }).click());
        await expect(drawer.getByRole("button", { name: `${name}, 0 conversations` })).toHaveAttribute("aria-expanded", "false");
        expect(await seriousViolations(page)).toEqual([]);
      } finally {
        // Leave the shared server as found, once a fold still waiting to be saved (a failed step) has gone.
        await page.waitForTimeout(1_000);
        await page.request.delete(`/api/groups/${group_id}`);
        await resetSettings(page, OFFICER);
      }
    });

    test("the sidebar as a drawer on a phone", async ({ page }) => {
      await signIn(page, OFFICER); // at desktop width: signIn checks the persona shown in the sidebar
      await page.setViewportSize({ width: 390, height: 844 });
      const menu = page.getByRole("button", { name: "Menu", exact: true });
      await expect(page.getByRole("navigation", { name: "Main" })).toBeHidden();
      expect(await seriousViolations(page)).toEqual([]);

      await menu.click();
      const drawer = page.getByRole("dialog", { name: "Menu" });
      await expect(drawer.getByRole("button", { name: /^Workspace/ })).toHaveAttribute("aria-expanded", "true");
      await expect(drawer.getByRole("link", { name: "Ask", exact: true })).toHaveCount(0); // #129
      // The footer (#123): the officer's name with Settings and Sign out, inside the drawer, its tooltip shown.
      await expect(drawer.getByText(`Signed in as ${OFFICER}`)).toBeVisible();
      await expect(drawer.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
      await drawer.getByRole("link", { name: "Settings", exact: true }).hover();
      await expect(drawer.getByRole("tooltip", { name: "Settings" })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
      expect(await seriousViolations(page)).toEqual([]);

      await page.keyboard.press("Escape");
      await expect(drawer).toBeHidden();
      await expect(menu).toBeFocused();
    });

    test("settings screen, its tooltip shown, also on a phone (#123)", async ({ page }) => {
      await signIn(page, OFFICER);
      const cog = page.getByRole("link", { name: "Settings", exact: true });
      await cog.click();
      await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
      await expect(page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "System" })).toBeChecked();
      await cog.focus(); // then by keyboard, so it is focus-visible
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await expect(cog).toBeFocused();
      await expect(page.getByRole("tooltip", { name: "Settings" })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await page.keyboard.press("Escape"); // dismissed, focus stays (WCAG 1.4.13)
      await expect(page.getByRole("tooltip", { name: "Settings" })).toBeHidden();
      await expect(cog).toBeFocused();

      await page.setViewportSize({ width: 390, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
      expect(await seriousViolations(page)).toEqual([]);
    });

    test.describe("with the sidebar resized (#127)", () => {
      test.afterEach(({ page }) => resetSettings(page, OFFICER));

      test("its edge focused by keyboard and stepped wider, on the Ask screen and the Library", async ({ page }) => {
        await signIn(page, OFFICER);
        const edge = page.getByRole("separator", { name: "Resize menu" });
        await edge.focus();
        await page.keyboard.press("PageUp");
        await expect(edge).toHaveAttribute("aria-valuenow", "19");
        await expect(edge).toBeFocused();
        expect(await seriousViolations(page)).toEqual([]);

        await visit(page, "/library");
        await page.getByRole("separator", { name: "Resize menu" }).focus();
        expect(await seriousViolations(page)).toEqual([]);
      });
    });

    test.describe("with the sidebar hidden (#126)", () => {
      test.afterEach(({ page }) => resetSettings(page, OFFICER));

      test("Show menu, Search and New conversation at the top left with a tooltip shown, a cited answer, search opened from there, the Library", async ({
        page,
      }) => {
        await signIn(page, OFFICER);
        await page.getByRole("button", { name: "Hide menu", exact: true }).click();
        const show = page.getByRole("button", { name: "Show menu", exact: true });
        await expect(show).toBeFocused();
        await expect(page.locator("#app-sidebar")).toBeHidden();
        await page.keyboard.press("Tab"); // by keyboard, so the tooltip shows on focus
        await page.keyboard.press("Shift+Tab");
        await expect(page.getByRole("tooltip", { name: "Show menu" })).toBeVisible();
        expect(await seriousViolations(page)).toEqual([]);

        await askInNewConversation(page, QUESTION);
        await expect(marker(answer(page), 1)).toBeVisible();
        expect(await seriousViolations(page)).toEqual([]);

        await page.getByRole("button", { name: "Search", exact: true }).click();
        await expect(page.getByRole("dialog", { name: "Search" })).toBeVisible();
        expect(await seriousViolations(page)).toEqual([]);
        await page.keyboard.press("Escape");

        await visit(page, "/library");
        await expect(page.locator("#app-sidebar")).toBeHidden();
        expect(await seriousViolations(page)).toEqual([]);
      });
    });
  });
}
