import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type OfficerSettings } from "@/lib/settings";
import { server, settingsSaves } from "@/test/msw";
import { inShell, OFFICER } from "@/test/shell";
import { SAVE_TOGETHER_MS } from "./SettingsContext";

const navigation = vi.hoisted(() => ({ pathname: "/library", push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ push: navigation.push, refresh: navigation.refresh }),
}));

type Thread = { thread_id: string; title: string; updated_at: string; group_id: string | null; pinned: number | null };
type Group = { group_id: string; name: string; pinned: number | null };

const thread = (thread_id: string, title: string, extra: Partial<Thread> = {}): Thread => ({
  thread_id,
  title,
  updated_at: `2026-11-0${thread_id.slice(1)}T10:00:00Z`,
  group_id: null,
  pinned: null,
  ...extra,
});

const ARREARS: Group = { group_id: "g1", name: "Arrears", pinned: null };
const RENEWALS: Group = { group_id: "g2", name: "Renewals", pinned: null };

const THREADS = [
  thread("t3", "Lucky Star arrears", { group_id: "g1" }),
  thread("t2", "What is a letter of demand?"),
  thread("t1", "Renewal for Golden Leaf"),
];

/** plg-api's conversations and groups; the settings saves are recorded. */
function api({ threads = THREADS, groups = [ARREARS] as Group[] } = {}) {
  server.use(
    http.get("/api/threads", () => HttpResponse.json(threads)),
    http.get("/api/approvals", () => HttpResponse.json([])),
    http.get("/api/groups", () => HttpResponse.json({ groups, recent: groups.length })),
  );
  return settingsSaves();
}

const conversations = () => screen.getByRole("navigation", { name: "Conversations" });

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  navigation.pathname = "/library";
});

describe("Folding the sidebar's sections (#128)", () => {
  it("Recent conversations' heading is a disclosure button with its count; it folds the conversations, saved for the officer", async () => {
    const saves = api();
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));
    const toggle = await within(conversations()).findByRole("button", { name: "Recent conversations, 2 conversations" });
    expect(screen.getByRole("heading", { level: 3, name: "Recent conversations, 2 conversations" })).toContainElement(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(within(toggle).getByText("2")).toBeVisible();
    expect(screen.getByRole("list", { name: "Recent conversations" })).toBeInTheDocument();

    await user.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("list", { name: "Recent conversations" })).toBeNull();
    expect(screen.queryByRole("button", { name: "What is a letter of demand?" })).toBeNull();
    await waitFor(() => expect(saves).toEqual([{ folded_sections: ["recent"] }]), { timeout: 3000 });

    await user.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "What is a letter of demand?" })).toBeInTheDocument();
    await waitFor(() => expect(saves).toEqual([{ folded_sections: ["recent"] }, { folded_sections: [] }]), { timeout: 3000 });
  });

  it("shows Recent's count only once its conversations are listed, never a 0 that isn't so", async () => {
    api();
    let answer: (() => void) | null = null;
    server.use(
      http.get("/api/threads", async () => {
        await new Promise<void>((resolve) => (answer = resolve));
        return HttpResponse.json(THREADS);
      }),
    );
    render(inShell(<p>screen</p>));
    const toggle = within(conversations()).getByRole("button", { name: /^Recent conversations/ });
    expect(toggle).toHaveAccessibleName("Recent conversations");
    expect(toggle).not.toHaveTextContent("0");

    await waitFor(() => expect(answer).not.toBeNull());
    answer!();

    await waitFor(() => expect(toggle).toHaveAccessibleName("Recent conversations, 2 conversations"));
  });

  it("saves several quick folds together, not one save each", async () => {
    const saves = api({ groups: [ARREARS, RENEWALS] });
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));

    await user.click(await within(conversations()).findByRole("button", { name: "Renewals, 0 conversations" }));
    await user.click(screen.getByRole("button", { name: "Arrears, 1 conversation" }));
    await user.click(screen.getByRole("button", { name: "Recent conversations, 2 conversations" }));
    await user.click(screen.getByRole("button", { name: "Groups" })); // last: Recent is among the groups (#130)

    await waitFor(() => expect(saves).toHaveLength(1), { timeout: 3000 });
    expect(saves).toEqual([{ folded_sections: ["groups", "recent"], folded_groups: ["g2", "g1"] }]);
    await new Promise((resolve) => setTimeout(resolve, SAVE_TOGETHER_MS + 200));
    expect(saves).toHaveLength(1);
  });

  it("sends a fold waiting to be saved as the page goes away, without waiting for a settings request still running", async () => {
    const saves = api();
    let answer: () => void = () => {};
    server.use(
      http.get("/api/settings", async () => {
        await new Promise<void>((resolve) => (answer = resolve)); // the background check, still running
        return HttpResponse.json(DEFAULT_SETTINGS);
      }),
    );
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));
    await user.click(await within(conversations()).findByRole("button", { name: /^Recent conversations, / }));

    fireEvent(window, new Event("pagehide"));

    await waitFor(() => expect(saves).toEqual([{ folded_sections: ["recent"] }]), { timeout: SAVE_TOGETHER_MS / 2 });
    answer();
  });

  it("folding Groups hides its groups, Recent conversations among them (#130), and New group; Pinned folds its pinned conversations and groups", async () => {
    api({
      threads: [thread("t4", "Pinned question", { pinned: 0 }), ...THREADS],
      groups: [{ ...RENEWALS, pinned: 1 }, ARREARS],
    });
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));
    const groupsToggle = await within(conversations()).findByRole("button", { name: "Groups", expanded: true });
    expect(screen.getByRole("heading", { level: 2, name: "Groups" })).toContainElement(groupsToggle);
    await screen.findByRole("button", { name: "Arrears, 1 conversation" });

    await user.click(groupsToggle);

    expect(groupsToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("list", { name: "Groups" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Arrears,/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "New group" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Recent conversations/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Pinned question" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Renewals, 0 conversations" })).toBeInTheDocument(); // a pinned group

    const pinnedToggle = screen.getByRole("button", { name: "Pinned", expanded: true });
    expect(screen.getByRole("heading", { level: 2, name: "Pinned" })).toContainElement(pinnedToggle);
    await user.click(pinnedToggle);

    expect(pinnedToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("list", { name: "Pinned" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pinned question" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Renewals,/ })).toBeNull();

    await user.click(groupsToggle);
    expect(screen.getByRole("button", { name: "New group" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Arrears, 1 conversation" })).toBeInTheDocument();
  });

  it("is folded from the first render as the officer's settings say: sections at once, groups as soon as they are listed", async () => {
    api({ groups: [ARREARS, RENEWALS] });
    const folds = { ...DEFAULT_SETTINGS, folded_sections: ["recent"], folded_groups: ["g1"] } satisfies OfficerSettings;
    server.use(http.get("/api/settings", () => HttpResponse.json(folds)));
    render(inShell(<p>screen</p>, OFFICER, folds));

    expect(screen.getByRole("button", { name: /^Recent conversations/ })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "Groups" })).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByRole("button", { name: "Arrears, 1 conversation" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "Renewals, 0 conversations" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByRole("button", { name: "Lucky Star arrears" })).toBeNull();
  });

  it("drops a deleted group from the saved folds", async () => {
    const saves = api({ groups: [ARREARS, RENEWALS] });
    server.use(http.delete("/api/groups/:id", () => new HttpResponse(null, { status: 204 })));
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));
    await user.click(await within(conversations()).findByRole("button", { name: "Arrears, 1 conversation" }));
    await user.click(screen.getByRole("button", { name: "Renewals, 0 conversations" }));
    await waitFor(() => expect(saves).toEqual([{ folded_groups: ["g1", "g2"] }]), { timeout: 3000 });

    await user.click(screen.getByRole("button", { name: "Options for group Arrears" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete group" }));
    await user.click(within(screen.getByRole("group", { name: "Delete group Arrears?" })).getByRole("button", { name: "Delete group" }));

    await waitFor(() => expect(saves).toEqual([{ folded_groups: ["g1", "g2"] }, { folded_groups: ["g2"] }]), { timeout: 3000 });
    expect(screen.getByRole("button", { name: "Groups" })).toHaveFocus();
  });

  it("drops the fold of a group deleted in another browser the next time folds are saved", async () => {
    const saves = api({ groups: [ARREARS] });
    const folds: OfficerSettings = { ...DEFAULT_SETTINGS, folded_groups: ["g-gone", "g1"] };
    server.use(http.get("/api/settings", () => HttpResponse.json(folds)));
    const user = userEvent.setup();
    render(inShell(<p>screen</p>, OFFICER, folds));
    expect(await within(conversations()).findByRole("button", { name: "Arrears, 1 conversation" })).toHaveAttribute("aria-expanded", "false");

    await user.click(screen.getByRole("button", { name: /^Recent conversations, / }));

    await waitFor(() => expect(saves).toEqual([{ folded_sections: ["recent"], folded_groups: ["g1"] }]), { timeout: 3000 });
  });

  it("saves only the folds that changed: sections saved in another order are left alone when a group folds", async () => {
    const saves = api();
    const folds: OfficerSettings = { ...DEFAULT_SETTINGS, folded_sections: ["recent", "pinned"] };
    server.use(http.get("/api/settings", () => HttpResponse.json(folds)));
    const user = userEvent.setup();
    render(inShell(<p>screen</p>, OFFICER, folds));

    await user.click(await within(conversations()).findByRole("button", { name: "Arrears, 1 conversation" }));

    await waitFor(() => expect(saves).toEqual([{ folded_groups: ["g1"] }]), { timeout: 3000 });
  });

  it("a conversation dropped on a folded group or a folded Recent still moves there; each stays folded, its count going up", async () => {
    const saves = api({ groups: [ARREARS] });
    const moves: string[] = [];
    server.use(
      http.put("/api/threads/:id/group", async ({ params, request }) => {
        const { group_id } = (await request.json()) as { group_id: string | null };
        moves.push(`${String(params.id)} ${group_id}`);
        return HttpResponse.json({ ...THREADS.find((t) => t.thread_id === params.id), group_id });
      }),
    );
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));
    const recentToggle = await within(conversations()).findByRole("button", { name: "Recent conversations, 2 conversations" });
    await user.click(screen.getByRole("button", { name: "Arrears, 1 conversation" }));

    drag(screen.getByRole("button", { name: "What is a letter of demand?" }), screen.getByRole("button", { name: /^Arrears,/ }));

    expect(await screen.findByRole("button", { name: "Arrears, 2 conversations" })).toHaveAttribute("aria-expanded", "false");
    expect(recentToggle).toHaveAccessibleName("Recent conversations, 1 conversation");

    await user.click(screen.getByRole("button", { name: "Arrears, 2 conversations" }));
    await user.click(recentToggle);
    drag(screen.getByRole("button", { name: "Lucky Star arrears" }), recentToggle);

    await waitFor(() => expect(recentToggle).toHaveAccessibleName("Recent conversations, 2 conversations"));
    expect(recentToggle).toHaveAttribute("aria-expanded", "false");
    expect(moves).toEqual(["t2 g1", "t3 null"]);
    await waitFor(() => expect(saves.at(-1)).toEqual({ folded_sections: ["recent"], folded_groups: [] }), { timeout: 3000 });
  });

  it("pinning while Pinned is folded unfolds it, so the pinned conversation keeps focus there", async () => {
    const threads = [thread("t4", "Pinned question", { pinned: 0 }), ...THREADS];
    api({ threads });
    server.use(
      http.put("/api/threads/:id/pin", ({ params }) =>
        HttpResponse.json({ ...threads.find((t) => t.thread_id === params.id), pinned: 1 }),
      ),
    );
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));
    await user.click(await within(conversations()).findByRole("button", { name: "Pinned" }));

    await user.click(screen.getByRole("button", { name: "Options for What is a letter of demand?" }));
    await user.click(screen.getByRole("menuitem", { name: "Pin" }));

    const pinned = await screen.findByRole("list", { name: "Pinned" });
    await waitFor(() => expect(within(pinned).getByRole("button", { name: "Options for What is a letter of demand?" })).toHaveFocus());
    expect(screen.getByRole("button", { name: "Pinned" })).toHaveAttribute("aria-expanded", "true");
  });
});

/** A browser drag of `source` dropped on `target` (jsdom has no DataTransfer: a stand-in records what is set). */
function drag(source: HTMLElement, target: HTMLElement) {
  const data = new Map<string, string>();
  const dataTransfer = {
    setData: (type: string, value: string) => void data.set(type, value),
    getData: (type: string) => data.get(type) ?? "",
    effectAllowed: "all",
    dropEffect: "none",
  };
  fireEvent.dragStart(source, { dataTransfer });
  fireEvent.dragEnter(target, { dataTransfer });
  fireEvent.dragOver(target, { dataTransfer });
  fireEvent.drop(target, { dataTransfer });
  fireEvent.dragEnd(source, { dataTransfer });
}
