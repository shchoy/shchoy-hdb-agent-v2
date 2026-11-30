import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AskScreen } from "@/app/AskScreen";
import { DEFAULT_SETTINGS } from "@/lib/settings";
import { server } from "@/test/msw";
import { inShell, OFFICER } from "@/test/shell";
import { approvalsFixture, fixture, sseResponse } from "@/test/sse";
import { useShell } from "./ShellContext";

const navigation = vi.hoisted(() => ({ pathname: "/", push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ push: navigation.push, refresh: navigation.refresh }),
}));

const PENDING = approvalsFixture("pending.json");
const THREADS = [
  { thread_id: "t9", title: "What is a letter of demand?", updated_at: "2026-11-02T10:00:00Z" },
  { thread_id: "t8", title: "Arrears for Cendana", updated_at: "2026-11-01T10:00:00Z" },
];

function api({ approvals = [] as unknown[], threads = THREADS } = {}) {
  server.use(
    http.get("/api/threads", () => HttpResponse.json(threads)),
    http.get("/api/approvals", () => HttpResponse.json(approvals)),
  );
}

function sidebarNav() {
  return screen.getByRole("navigation", { name: "Main" });
}

beforeEach(() => {
  sessionStorage.clear();
  navigation.pathname = "/";
  navigation.push.mockReset();
});

describe("App shell", () => {
  it("lists every section, marking the current one", () => {
    api();
    navigation.pathname = "/tasks";
    render(inShell(<p>Tasks screen</p>));

    const links = within(sidebarNav()).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual([
      "Ask",
      "Approvals",
      "Tasks",
      "Document check",
      "Library",
      "Memory",
    ]);
    expect(within(sidebarNav()).getByRole("link", { name: "Tasks" })).toHaveAttribute("aria-current", "page");
    expect(within(sidebarNav()).getByRole("link", { name: "Ask" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("main")).toHaveTextContent("Tasks screen");
  });

  it("ends with only the officer's name, a Settings icon link and a Sign out icon button, each with a tooltip (#123)", () => {
    api();
    render(inShell(<p>screen</p>));

    expect(screen.getByText(OFFICER.name)).toHaveTextContent(`Signed in as ${OFFICER.name}`); // "Signed in as" for screen readers only
    expect(screen.queryByText(new RegExp(OFFICER.title))).toBeNull();
    expect(screen.queryByText(/Officer$/)).toBeNull(); // no role
    const settings = screen.getByRole("link", { name: "Settings" });
    expect(settings).toHaveAttribute("href", "/settings");
    expect(settings).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    expect(screen.getByRole("tooltip", { name: "Settings" })).toHaveTextContent(/^Settings$/);
    expect(screen.getByRole("tooltip", { name: "Sign out" })).toHaveTextContent(/^Sign out$/);
  });

  it("marks Settings as the current page while on it", () => {
    api();
    navigation.pathname = "/settings";
    render(inShell(<p>Settings screen</p>));

    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute("aria-current", "page");
    expect(within(sidebarNav()).queryByRole("link", { current: "page" })).toBeNull();
  });

  it("signs out and goes to the sign-in page", async () => {
    api();
    let signedOut = false;
    server.use(
      http.delete("/api/session", () => {
        signedOut = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const dark = { ...DEFAULT_SETTINGS, theme: "dark", color_scheme: "violet" } as const;
    server.use(http.get("/api/settings", () => HttpResponse.json(dark)));
    const user = userEvent.setup();
    render(inShell(<p>screen</p>, OFFICER, dark));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.colorScheme).toBe("violet");

    await user.click(screen.getByRole("button", { name: "Sign out" }));

    await waitFor(() => expect(navigation.push).toHaveBeenCalledWith("/sign-in"));
    expect(signedOut).toBe(true);
    expect(document.documentElement.dataset.theme).toBeUndefined(); // the sign-in page follows the OS (#123)
    expect(document.documentElement.dataset.colorScheme).toBe("orange"); // and is Orange, the default (#125)
  });

  it("counts the approvals waiting for the officer, as many as the inbox lists", async () => {
    api({ approvals: PENDING });
    render(inShell(<p>screen</p>));

    const link = within(sidebarNav()).getByRole("link", { name: /^Approvals/ });
    await waitFor(() => expect(link).toHaveAccessibleName(`Approvals, ${PENDING.length} pending`));
  });

  it("shows no count when nothing is waiting", async () => {
    let asked = 0;
    server.use(
      http.get("/api/threads", () => HttpResponse.json([])),
      http.get("/api/approvals", () => {
        asked++;
        return HttpResponse.json([]);
      }),
    );
    render(inShell(<p>screen</p>));

    await waitFor(() => expect(asked).toBe(1));
    expect(within(sidebarNav()).getByRole("link", { name: "Approvals" })).toHaveAccessibleName("Approvals");
  });

  it("counts an action an answer proposed once the answer is done", async () => {
    let approvals: unknown[] = [];
    server.use(
      http.get("/api/threads", () => HttpResponse.json([])),
      http.get("/api/approvals", () => HttpResponse.json(approvals)),
      http.post("/api/threads", () => HttpResponse.json({ thread_id: "t1" }, { status: 201 })),
      http.post("/api/threads/:id/runs", () => {
        approvals = PENDING.slice(0, 1);
        return sseResponse(fixture("draft"));
      }),
    );
    const user = userEvent.setup();
    render(inShell(<AskScreen />));

    await user.type(screen.getByLabelText("Your question"), "Draft a reminder");
    await user.click(screen.getByRole("button", { name: "Ask" }));

    await waitFor(
      () =>
        expect(within(sidebarNav()).getByRole("link", { name: /^Approvals/ })).toHaveAccessibleName(
          "Approvals, 1 pending",
        ),
      { timeout: 5000 },
    );
  }, 10_000);

  it("lists recent conversations; picking one elsewhere opens it on the Ask screen", async () => {
    api();
    navigation.pathname = "/library";
    const user = userEvent.setup();
    render(inShell(<p>Library screen</p>));

    const conversations = screen.getByRole("navigation", { name: "Conversations" });
    await user.click(await within(conversations).findByRole("button", { name: "Arrears for Cendana" }));

    expect(sessionStorage.getItem("plg_active_thread")).toBe("t8");
    expect(navigation.push).toHaveBeenCalledWith("/");
  });

  it("starts a new conversation on the Ask screen from elsewhere", async () => {
    api();
    sessionStorage.setItem("plg_active_thread", "t9");
    navigation.pathname = "/memory";
    const user = userEvent.setup();
    render(inShell(<p>Memory screen</p>));

    await user.click(screen.getByRole("button", { name: "New conversation" }));

    expect(sessionStorage.getItem("plg_active_thread")).toBeNull();
    expect(navigation.push).toHaveBeenCalledWith("/");
  });

  it("marks the conversation open on the Ask screen", async () => {
    api();
    server.use(
      http.get("/api/threads/t9", () =>
        HttpResponse.json({ thread_id: "t9", title: THREADS[0].title, messages: [], summary: "", running: null }),
      ),
    );
    const user = userEvent.setup();
    render(inShell(<AskScreen />));

    const conversations = screen.getByRole("navigation", { name: "Conversations" });
    const picked = await within(conversations).findByRole("button", { name: THREADS[0].title });
    await user.click(picked);

    await waitFor(() => expect(picked).toHaveAttribute("aria-current", "true"));
    expect(navigation.push).not.toHaveBeenCalled();
  });
});

describe("Drawer", () => {
  it("opens from a labelled button, moves focus into it, and closes on Escape back to the button", async () => {
    api();
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));
    const menu = screen.getByRole("button", { name: "Menu" });
    expect(menu).toHaveAttribute("aria-expanded", "false");

    await user.click(menu);

    const drawer = screen.getByRole("dialog", { name: "Menu" });
    expect(menu).toHaveAttribute("aria-expanded", "true");
    expect(drawer).toContainElement(document.activeElement as HTMLElement);
    expect(screen.getByRole("main", { hidden: true })).toHaveAttribute("inert");

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(menu).toHaveAttribute("aria-expanded", "false");
    expect(menu).toHaveFocus();
  });

  it("keeps Tab inside the open drawer", async () => {
    api({ threads: [] });
    const user = userEvent.setup();
    render(inShell(<button type="button">On the screen</button>));
    await user.click(screen.getByRole("button", { name: "Menu" }));
    const drawer = screen.getByRole("dialog", { name: "Menu" });

    for (let i = 0; i < 12; i++) {
      await user.tab();
      expect(drawer).toContainElement(document.activeElement as HTMLElement);
    }
    await user.tab({ shift: true });
    expect(drawer).toContainElement(document.activeElement as HTMLElement);
  });

  it("closes once a section is picked", async () => {
    api();
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));
    await user.click(screen.getByRole("button", { name: "Menu" }));

    await user.click(within(screen.getByRole("dialog", { name: "Menu" })).getByRole("link", { name: "Library" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("Hiding the sidebar (#126)", () => {
  /** The settings saves the shell sends (plg-api answers with the officer's settings after each). */
  function saves() {
    const sent: unknown[] = [];
    server.use(
      http.patch("/api/settings", async ({ request }) => {
        const changes = (await request.json()) as Record<string, unknown>;
        sent.push(changes);
        return HttpResponse.json({ ...DEFAULT_SETTINGS, ...changes });
      }),
    );
    return sent;
  }

  it("Hide menu hides it; Show menu takes focus at the top left, Search and New conversation beside it; the choice is saved", async () => {
    api();
    const sent = saves();
    navigation.pathname = "/library";
    const user = userEvent.setup();
    render(inShell(<button type="button">On the screen</button>));
    const hide = screen.getByRole("button", { name: "Hide menu" });
    expect(hide).toHaveAttribute("aria-keyshortcuts", "Control+B Meta+B");
    expect(screen.getByRole("tooltip", { name: "Hide menu" })).toHaveTextContent("Ctrl B");

    await user.click(hide);

    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Conversations" })).toBeNull();
    const show = screen.getByRole("button", { name: "Show menu" });
    expect(show).toHaveFocus();
    expect(show).toHaveAttribute("aria-keyshortcuts", "Control+B Meta+B");
    expect(screen.getByRole("tooltip", { name: "Show menu" })).toHaveTextContent("Ctrl B");
    await user.tab();
    expect(screen.getByRole("button", { name: "Search" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "New conversation" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "On the screen" })).toHaveFocus();
    await waitFor(() => expect(sent).toEqual([{ sidebar: "hidden" }]));

    await user.click(screen.getByRole("button", { name: "New conversation" }));
    expect(navigation.push).toHaveBeenCalledWith("/");
  });

  it("is hidden from the first render when the officer's settings say so; Show menu brings it back, focus in it", async () => {
    api();
    const hidden = { ...DEFAULT_SETTINGS, sidebar: "hidden" } as const;
    server.use(http.get("/api/settings", () => HttpResponse.json(hidden)));
    const sent = saves();
    const user = userEvent.setup();
    render(inShell(<p>screen</p>, OFFICER, hidden));
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Show menu" }));

    expect(within(sidebarNav()).getByRole("link", { name: "Ask" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hide menu" })).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Show menu" })).toBeNull();
    await waitFor(() => expect(sent).toEqual([{ sidebar: "shown" }]));
  });

  it("Ctrl+B or ⌘B hides and shows it from anywhere, focus moving likewise", async () => {
    api();
    const sent = saves();
    const user = userEvent.setup();
    render(inShell(<textarea aria-label="Your question" />));
    await user.click(screen.getByLabelText("Your question"));

    await user.keyboard("{Control>}b{/Control}");

    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
    expect(screen.getByRole("button", { name: "Show menu" })).toHaveFocus();

    await user.click(screen.getByLabelText("Your question"));
    await user.keyboard("{Meta>}b{/Meta}");

    expect(sidebarNav()).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hide menu" })).toHaveFocus();
    await waitFor(() => expect(sent).toEqual([{ sidebar: "hidden" }, { sidebar: "shown" }]));
  });

  it("Ctrl+K still opens search while it is hidden, as does Search beside Show menu; focus goes back on closing", async () => {
    api();
    const nothing = { conversations: [], documents: [], uploads: [], approvals: [], decisions: [], memories: [] };
    server.use(http.get("/api/search", () => HttpResponse.json(nothing)));
    const hidden = { ...DEFAULT_SETTINGS, sidebar: "hidden" } as const;
    server.use(http.get("/api/settings", () => HttpResponse.json(hidden)));
    const user = userEvent.setup();
    render(inShell(<button type="button">On the screen</button>, OFFICER, hidden));
    await user.click(screen.getByRole("button", { name: "On the screen" }));

    await user.keyboard("{Control>}k{/Control}");

    expect(screen.getByRole("dialog", { name: "Search" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Search" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "On the screen" })).toHaveFocus();

    const search = screen.getByRole("button", { name: "Search" });
    expect(search).toHaveAttribute("aria-keyshortcuts", "Control+K Meta+K");
    expect(screen.getByRole("tooltip", { name: "Search" })).toHaveTextContent("Ctrl K");
    await user.click(search);
    expect(screen.getByRole("dialog", { name: "Search" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(search).toHaveFocus();
  });

  it("moves focus to Show menu when another browser's choice hides it while focus is in it", async () => {
    api();
    server.use(http.get("/api/settings", () => HttpResponse.json({ ...DEFAULT_SETTINGS, sidebar: "hidden" })));
    render(inShell(<p>screen</p>));
    screen.getByRole("button", { name: "New conversation" }).focus(); // before the background check answers

    await waitFor(() => expect(screen.getByRole("button", { name: "Show menu" })).toHaveFocus());
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
  });

  it("keeps New conversation beside Show menu focusable, its tooltip there, while the open conversation answers", async () => {
    api();
    const hidden = { ...DEFAULT_SETTINGS, sidebar: "hidden" } as const;
    server.use(http.get("/api/settings", () => HttpResponse.json(hidden)));
    function Answering() {
      const shell = useShell();
      useEffect(() => shell.report("t9", true), [shell]);
      return <p>answering</p>;
    }
    const user = userEvent.setup();
    render(inShell(<Answering />, OFFICER, hidden));
    const startNew = screen.getByRole("button", { name: "New conversation" });
    await waitFor(() => expect(startNew).toHaveAttribute("aria-disabled", "true"));

    await user.click(screen.getByRole("button", { name: "Search" }));
    await user.keyboard("{Escape}");
    await user.tab();
    expect(startNew).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(navigation.push).not.toHaveBeenCalled();
  });

  describe("below a tablet width", () => {
    /** A phone's window: the sidebar is the drawer behind Menu. */
    function narrowWindow() {
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches: query === "(max-width: 47.99rem)",
        addEventListener() {},
        removeEventListener() {},
      }));
    }

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("hands Show menu's focus to the Menu button when the window narrows to a phone's", async () => {
      api();
      const query = { matches: false, onChange: () => {} };
      vi.stubGlobal("matchMedia", () => ({
        get matches() {
          return query.matches;
        },
        addEventListener: (_: string, listener: () => void) => (query.onChange = listener),
        removeEventListener() {},
      }));
      const hidden = { ...DEFAULT_SETTINGS, sidebar: "hidden" } as const;
      server.use(http.get("/api/settings", () => HttpResponse.json(hidden)));
      render(inShell(<p>screen</p>, OFFICER, hidden));
      screen.getByRole("button", { name: "Show menu" }).focus();

      query.matches = true;
      act(() => query.onChange());

      expect(screen.getByRole("button", { name: "Menu" })).toHaveFocus();
    });

    it("Menu opens the drawer as ever though the officer hid the sidebar on a desktop; Ctrl+B changes nothing", async () => {
      api();
      narrowWindow();
      const hidden = { ...DEFAULT_SETTINGS, sidebar: "hidden" } as const;
      server.use(http.get("/api/settings", () => HttpResponse.json(hidden)));
      const sent = saves();
      const user = userEvent.setup();
      render(inShell(<p>screen</p>, OFFICER, hidden));

      await user.click(screen.getByRole("button", { name: "Menu" }));

      const drawer = screen.getByRole("dialog", { name: "Menu" });
      expect(within(drawer).getByRole("navigation", { name: "Main" })).toBeInTheDocument();
      expect(within(drawer).queryByRole("button", { name: "Hide menu" })).toBeNull();
      expect(drawer).toContainElement(document.activeElement as HTMLElement);

      await user.keyboard("{Control>}b{/Control}");

      expect(screen.getByRole("dialog", { name: "Menu" })).toBeInTheDocument();
      await user.keyboard("{Escape}");
      expect(screen.getByRole("button", { name: "Menu" })).toHaveFocus();
      await user.keyboard("{Control>}b{/Control}");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(sent).toEqual([]);
    });
  });
});

describe("Resizing the sidebar (#127)", () => {
  /** The settings saves the shell sends (plg-api answers with the officer's settings after each). */
  function saves() {
    const sent: unknown[] = [];
    server.use(
      http.patch("/api/settings", async ({ request }) => {
        const changes = (await request.json()) as Record<string, unknown>;
        sent.push(changes);
        return HttpResponse.json({ ...DEFAULT_SETTINGS, ...changes });
      }),
    );
    return sent;
  }

  function edge() {
    return screen.getByRole("separator", { name: "Resize menu" });
  }

  /** The sidebar's width as the shell lays it out (its grid column). */
  function laidOut() {
    return document.querySelector<HTMLElement>("[data-sidebar]")!.style.getPropertyValue("--sidebar-chosen-width");
  }

  function expectWidth(rem: number) {
    expect(edge()).toHaveAttribute("aria-valuenow", String(rem));
    expect(edge()).toHaveAttribute("aria-valuetext", `${rem} rem wide`);
    expect(laidOut()).toBe(`${rem}rem`);
  }

  it("is a focusable vertical separator for the sidebar, its width between 14rem and 28rem, 17rem by default", () => {
    api();
    render(inShell(<p>screen</p>));

    expect(edge()).toHaveAttribute("aria-orientation", "vertical");
    expect(edge()).toHaveAttribute("aria-controls", "app-sidebar");
    expect(edge()).toHaveAttribute("aria-valuemin", "14");
    expect(edge()).toHaveAttribute("aria-valuemax", "28");
    expect(edge()).toHaveAttribute("tabindex", "0");
    expectWidth(17);
  });

  it("is the saved width from the first render", () => {
    api();
    const wide = { ...DEFAULT_SETTINGS, sidebar_width: 22.5 };
    server.use(http.get("/api/settings", () => HttpResponse.json(wide)));
    render(inShell(<p>screen</p>, OFFICER, wide));

    expectWidth(22.5);
  });

  it("steps by half a rem with the arrow keys, 2rem with Page Up / Down, to its limits with Home / End; each step saved", async () => {
    api();
    const sent = saves();
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));
    edge().focus();

    await user.keyboard("{ArrowRight}{ArrowRight}");
    expectWidth(18);
    await user.keyboard("{ArrowLeft}{ArrowDown}");
    expectWidth(17);
    await user.keyboard("{ArrowUp}{PageUp}");
    expectWidth(19.5);
    await user.keyboard("{PageDown}");
    expectWidth(17.5);
    await user.keyboard("{End}{ArrowRight}{PageUp}");
    expectWidth(28);
    await user.keyboard("{Home}{ArrowLeft}{PageDown}");
    expectWidth(14);

    expect(edge()).toHaveFocus();
    await waitFor(() =>
      expect(sent).toEqual([17.5, 18, 17.5, 17, 17.5, 19.5, 17.5, 28, 14].map((w) => ({ sidebar_width: w }))),
    );
  });

  it("follows the pointer while dragged, within the limits, and saves the width once, when the drag ends", async () => {
    api();
    const sent = saves();
    render(inShell(<p>screen</p>));
    const at = 17 * 16;

    fireEvent.pointerDown(edge(), { clientX: at, button: 0, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: at + 40, pointerId: 1 }); // 2.5rem
    expectWidth(19.5);
    fireEvent.pointerMove(window, { clientX: at + 43, pointerId: 1 }); // to the nearest quarter rem
    expectWidth(19.75);
    fireEvent.pointerMove(window, { clientX: 2000, pointerId: 1 });
    expectWidth(28);
    fireEvent.pointerMove(window, { clientX: 10, pointerId: 1 });
    expectWidth(14);
    fireEvent.pointerMove(window, { clientX: at + 80, pointerId: 1 });
    expect(sent).toEqual([]);
    fireEvent.pointerUp(window, { clientX: at + 80, pointerId: 1 });

    expectWidth(22);
    await waitFor(() => expect(sent).toEqual([{ sidebar_width: 22 }]));
    fireEvent.pointerMove(window, { clientX: at, pointerId: 1 }); // the drag is over
    expectWidth(22);
    expect(sent).toHaveLength(1);
  });

  it("drops a drag the sidebar is hidden during: unsaved, and shown again at the saved width", async () => {
    api();
    const sent = saves();
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));

    fireEvent.pointerDown(edge(), { clientX: 272, button: 0, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 352, pointerId: 1 });
    expectWidth(22);
    await user.keyboard("{Control>}b{/Control}");
    expect(screen.queryByRole("separator")).toBeNull();
    fireEvent.pointerUp(window, { clientX: 352, pointerId: 1 });
    await user.click(screen.getByRole("button", { name: "Show menu" }));

    expectWidth(17);
    await waitFor(() => expect(sent).toEqual([{ sidebar: "hidden" }, { sidebar: "shown" }]));
  });

  it("saves nothing for a press that doesn't move it", async () => {
    api();
    const sent = saves();
    render(inShell(<p>screen</p>));

    fireEvent.pointerDown(edge(), { clientX: 272, button: 0, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 272, pointerId: 1 });

    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toEqual([]);
    expectWidth(17);
  });

  it("goes back to 17rem on a double click", async () => {
    api();
    const wide = { ...DEFAULT_SETTINGS, sidebar_width: 25 };
    server.use(http.get("/api/settings", () => HttpResponse.json(wide)));
    const sent = saves();
    const user = userEvent.setup();
    render(inShell(<p>screen</p>, OFFICER, wide));

    await user.dblClick(edge());

    expectWidth(17);
    await waitFor(() => expect(sent).toEqual([{ sidebar_width: 17 }]));
  });

  it("is gone while the sidebar is hidden; showing it brings back the saved width", async () => {
    api();
    const hidden = { ...DEFAULT_SETTINGS, sidebar: "hidden", sidebar_width: 24 } as const;
    server.use(http.get("/api/settings", () => HttpResponse.json(hidden)));
    saves();
    const user = userEvent.setup();
    render(inShell(<p>screen</p>, OFFICER, hidden));
    expect(screen.queryByRole("separator")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Show menu" }));

    expectWidth(24);
  });
});
