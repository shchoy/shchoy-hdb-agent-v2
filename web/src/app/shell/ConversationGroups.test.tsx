import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { server, settingsSaves } from "@/test/msw";
import { DEFAULT_SETTINGS } from "@/lib/settings";
import { inShell, OFFICER } from "@/test/shell";

const navigation = vi.hoisted(() => ({ pathname: "/library", push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ push: navigation.push, refresh: navigation.refresh }),
}));

type Thread = { thread_id: string; title: string; updated_at: string; group_id: string | null };
type Group = { group_id: string; name: string; pinned?: number | null };

/** plg-api's conversations and groups (and Recent's place among them, #130: last unless `recent` says otherwise),
 * changed as the BFF is asked to; every changing request is recorded. */
function api(start: { groups?: Group[]; recent?: number; threads?: Thread[]; refuseMove?: string; refuseOrder?: boolean } = {}) {
  let groups: Group[] = start.groups ?? [];
  let recent = start.recent ?? groups.length;
  let threads: Thread[] = start.threads ?? [
    { thread_id: "t9", title: "What is a letter of demand?", updated_at: "2026-11-02T10:00:00Z", group_id: null },
    { thread_id: "t8", title: "Arrears for Cendana", updated_at: "2026-11-01T10:00:00Z", group_id: null },
  ];
  const requests: string[] = [];
  server.use(
    http.get("/api/threads", () => HttpResponse.json(threads)),
    http.get("/api/approvals", () => HttpResponse.json([])),
    http.get("/api/groups", () => HttpResponse.json({ groups, recent })),
    http.post("/api/groups", async ({ request }) => {
      const { name } = (await request.json()) as { name: string };
      requests.push(`POST ${name}`);
      const group = { group_id: `g${groups.length + 1}`, name };
      if (groups.slice(recent).some((g) => g.pinned == null)) groups = [...groups, group];
      else {
        groups = [...groups.slice(0, recent), group, ...groups.slice(recent)];
        recent += 1; // Recent last under Groups stays last
      }
      return HttpResponse.json(group, { status: 201 });
    }),
    http.patch("/api/groups/:id", async ({ params, request }) => {
      const { name } = (await request.json()) as { name: string };
      requests.push(`PATCH ${String(params.id)} ${name}`);
      groups = groups.map((g) => (g.group_id === params.id ? { ...g, name } : g));
      return HttpResponse.json(groups.find((g) => g.group_id === params.id));
    }),
    http.delete("/api/groups/:id", ({ params }) => {
      requests.push(`DELETE group ${String(params.id)}`);
      const at = groups.findIndex((g) => g.group_id === params.id);
      if (at >= 0 && at < recent) recent -= 1;
      groups = groups.filter((g) => g.group_id !== params.id);
      threads = threads.map((t) => (t.group_id === params.id ? { ...t, group_id: null } : t));
      return new HttpResponse(null, { status: 204 });
    }),
    http.put("/api/threads/:id/group", async ({ params, request }) => {
      const { group_id } = (await request.json()) as { group_id: string | null };
      requests.push(`MOVE ${String(params.id)} ${group_id}`);
      if (start.refuseMove) return HttpResponse.json({ detail: start.refuseMove }, { status: 404 });
      threads = threads.map((t) => (t.thread_id === params.id ? { ...t, group_id } : t));
      return HttpResponse.json(threads.find((t) => t.thread_id === params.id));
    }),
    http.put("/api/groups/order", async ({ request }) => {
      const { group_ids } = (await request.json()) as { group_ids: string[] };
      requests.push(`ORDER ${group_ids.join(",")}`);
      if (start.refuseOrder) return HttpResponse.json({ detail: "Your groups have changed: reload and try again" }, { status: 409 });
      groups = group_ids.filter((id) => id !== "recent").map((id) => groups.find((g) => g.group_id === id)!);
      recent = group_ids.indexOf("recent");
      return HttpResponse.json({ groups, recent });
    }),
    http.delete("/api/threads/:id", ({ params }) => {
      requests.push(`DELETE ${String(params.id)}`);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return requests;
}

const conversations = () => screen.getByRole("navigation", { name: "Conversations" });
const recent = () => screen.getByRole("list", { name: "Recent conversations" });
const group = (name: string) => screen.getByRole("list", { name });
const announced = () => screen.getByRole("status", { name: "Conversation updates" });
const titles = (list: HTMLElement) =>
  within(list)
    .queryAllByRole("button", { name: /^(?!Options)/ })
    .map((b) => b.textContent);

async function moveTo(user: ReturnType<typeof userEvent.setup>, title: string, destination: string) {
  await user.click(await within(conversations()).findByRole("button", { name: `Options for ${title}` }));
  await user.click(screen.getByRole("menuitem", { name: "Move to group…" }));
  await user.click(screen.getByRole("menuitemradio", { name: destination }));
}

/** The unpinned groups' names, in order, with Recent conversations at its place (#130). */
const groupNames = () =>
  within(screen.getByRole("list", { name: "Groups" }))
    .queryAllByRole("button", { name: /, \d+ conversations?$/ })
    .map((b) => b.textContent?.replace(/\d+.*$/, ""));

/** A browser drag of `source` dropped on `target` (jsdom has no DataTransfer: a stand-in records what is set). */
function drag(source: HTMLElement, target: HTMLElement, { drop = true } = {}) {
  const data = new Map<string, string>();
  const dataTransfer = {
    setData: (type: string, value: string) => void data.set(type, value),
    getData: (type: string) => data.get(type) ?? "",
    get types() {
      return [...data.keys()];
    },
    effectAllowed: "all",
    dropEffect: "none",
  };
  fireEvent.dragStart(source, { dataTransfer });
  fireEvent.dragEnter(target, { dataTransfer });
  fireEvent.dragOver(target, { dataTransfer });
  if (!drop) return () => fireEvent.dragEnd(source, { dataTransfer });
  fireEvent.drop(target, { dataTransfer });
  fireEvent.dragEnd(source, { dataTransfer });
  return () => {};
}

const THREE = [
  { group_id: "g1", name: "Arrears" },
  { group_id: "g2", name: "Renewals" },
  { group_id: "g3", name: "Works" },
];

beforeEach(() => {
  sessionStorage.clear();
  navigation.pathname = "/library";
});

describe("Conversation groups", () => {
  it("creates a group from New group, announced, focus back on New group", async () => {
    const requests = api();
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));

    const create = await within(conversations()).findByRole("button", { name: "New group" });
    await user.click(create);
    await user.keyboard("  Arrears   cases {Enter}");

    expect(await screen.findByRole("button", { name: /^Arrears cases/, expanded: true })).toBeInTheDocument();
    expect(requests).toEqual(["POST Arrears cases"]);
    expect(announced()).toHaveTextContent("Created group Arrears cases");
    expect(screen.getByRole("button", { name: "New group" })).toHaveFocus();
  });

  it("Escape cancels a new group; a blank name is refused", async () => {
    const requests = api();
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));

    await user.click(await within(conversations()).findByRole("button", { name: "New group" }));
    await user.click(screen.getByRole("button", { name: "Create" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Give the group a name.");
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("textbox", { name: "Group name" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New group" })).toHaveFocus();
    expect(requests).toEqual([]);
  });

  it("Move to group… lists the groups and No group, moves the conversation and announces it", async () => {
    const requests = api({ groups: [{ group_id: "g1", name: "Arrears" }, { group_id: "g2", name: "Renewals" }] });
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));
    await within(conversations()).findByRole("button", { name: "Options for Arrears for Cendana" });

    await user.click(screen.getByRole("button", { name: "Options for Arrears for Cendana" }));
    await user.click(screen.getByRole("menuitem", { name: "Move to group…" }));
    const choices = screen.getByRole("menu", { name: "Move Arrears for Cendana to" });
    expect(within(choices).getAllByRole("menuitemradio").map((c) => [c.textContent, c.getAttribute("aria-checked")])).toEqual([
      ["Arrears", "false"],
      ["Renewals", "false"],
      ["No group", "true"],
    ]);
    expect(within(choices).getByRole("menuitemradio", { name: "No group" })).toHaveFocus();
    await user.keyboard("{Home}{Enter}");

    await waitFor(() => expect(titles(group("Arrears"))).toEqual(["Arrears for Cendana"]));
    expect(titles(recent())).toEqual(["What is a letter of demand?"]);
    expect(announced()).toHaveTextContent("Moved Arrears for Cendana to Arrears");
    expect(screen.getByRole("button", { name: "Options for Arrears for Cendana" })).toHaveFocus();

    await moveTo(user, "Arrears for Cendana", "No group");

    await waitFor(() => expect(titles(recent())).toEqual(["What is a letter of demand?", "Arrears for Cendana"]));
    expect(announced()).toHaveTextContent("Moved Arrears for Cendana to Recent");
    expect(requests).toEqual(["MOVE t8 g1", "MOVE t8 null"]);
  });

  it("Escape leaves Move to group… back on the Options button; a refused move is shown", async () => {
    api({ groups: [{ group_id: "g1", name: "Arrears" }], refuseMove: "Group not found" });
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));
    const options = await within(conversations()).findByRole("button", { name: "Options for Arrears for Cendana" });

    await user.click(options);
    await user.click(screen.getByRole("menuitem", { name: "Move to group…" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(options).toHaveFocus();

    await moveTo(user, "Arrears for Cendana", "Arrears");

    expect(await screen.findByRole("alert")).toHaveTextContent("Group not found");
    expect(titles(recent())).toContain("Arrears for Cendana");
  });

  it("lists a group's conversations newest first", async () => {
    api({
      groups: [{ group_id: "g1", name: "Arrears" }],
      threads: [
        { thread_id: "t3", title: "Newest", updated_at: "2026-11-03T10:00:00Z", group_id: "g1" },
        { thread_id: "t2", title: "Loose", updated_at: "2026-11-02T10:00:00Z", group_id: null },
        { thread_id: "t1", title: "Oldest", updated_at: "2026-11-01T10:00:00Z", group_id: "g1" },
      ],
    });
    render(inShell(<p>screen</p>));

    await waitFor(() => expect(titles(group("Arrears"))).toEqual(["Newest", "Oldest"]));
    expect(titles(recent())).toEqual(["Loose"]);
  });

  it("renames a group in place, announced", async () => {
    const requests = api({ groups: [{ group_id: "g1", name: "Arrears" }] });
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));

    await user.click(await within(conversations()).findByRole("button", { name: "Options for group Arrears" }));
    await user.click(screen.getByRole("menuitem", { name: "Rename group" }));
    const field = screen.getByRole("textbox", { name: "Group name" });
    await user.clear(field);
    await user.type(field, "Arrears 2026{Enter}");

    expect(await screen.findByRole("button", { name: /^Arrears 2026/ })).toBeInTheDocument();
    expect(requests).toEqual(["PATCH g1 Arrears 2026"]);
    expect(announced()).toHaveTextContent("Renamed group to Arrears 2026");
    expect(screen.getByRole("button", { name: "Options for group Arrears 2026" })).toHaveFocus();
  });

  it("deletes a group after confirming: its conversations go back to Recent, none is deleted", async () => {
    const requests = api({
      groups: [{ group_id: "g1", name: "Arrears" }],
      threads: [
        { thread_id: "t9", title: "What is a letter of demand?", updated_at: "2026-11-02T10:00:00Z", group_id: "g1" },
        { thread_id: "t8", title: "Arrears for Cendana", updated_at: "2026-11-01T10:00:00Z", group_id: null },
      ],
    });
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));

    await user.click(await within(conversations()).findByRole("button", { name: "Options for group Arrears" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete group" }));
    const confirm = screen.getByRole("group", { name: "Delete group Arrears?" });
    expect(within(confirm).getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(confirm).toHaveTextContent("Its conversations go back to Recent");
    await user.click(within(confirm).getByRole("button", { name: "Delete group" }));

    await waitFor(() => expect(screen.queryByRole("list", { name: "Arrears" })).not.toBeInTheDocument());
    expect(titles(recent())).toEqual(["What is a letter of demand?", "Arrears for Cendana"]);
    expect(requests).toEqual(["DELETE group g1"]);
    expect(announced()).toHaveTextContent("Deleted group Arrears. Its conversations are back in Recent.");
    expect(screen.getByRole("button", { name: "Groups" })).toHaveFocus();
  });

  it("collapses and expands a group, saved with the officer's settings (#128)", async () => {
    api({
      groups: [{ group_id: "g1", name: "Arrears" }],
      threads: [{ thread_id: "t1", title: "In a group", updated_at: "2026-11-01T10:00:00Z", group_id: "g1" }],
    });
    const saves = settingsSaves();
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));
    const toggle = await screen.findByRole("button", { name: /^Arrears/, expanded: true });
    expect(toggle).toHaveAccessibleName("Arrears, 1 conversation");

    await user.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "In a group" })).not.toBeInTheDocument();
    await waitFor(() => expect(saves).toEqual([{ folded_groups: ["g1"] }]), { timeout: 3000 });

    await user.click(toggle);
    expect(screen.getByRole("button", { name: "In a group" })).toBeInTheDocument();
    await waitFor(() => expect(saves).toEqual([{ folded_groups: ["g1"] }, { folded_groups: [] }]), { timeout: 3000 });
  });

  it("moving into a collapsed group opens it, so the moved conversation keeps focus", async () => {
    api({ groups: [{ group_id: "g1", name: "Arrears" }] });
    const user = userEvent.setup();
    const folds = { ...DEFAULT_SETTINGS, folded_groups: ["g1"] };
    server.use(http.get("/api/settings", () => HttpResponse.json(folds)));
    render(inShell(<p>screen</p>, OFFICER, folds));

    await moveTo(user, "Arrears for Cendana", "Arrears");

    await waitFor(() => expect(screen.getByRole("button", { name: "Options for Arrears for Cendana" })).toHaveFocus());
    expect(screen.getByRole("button", { name: /^Arrears,/ })).toHaveAttribute("aria-expanded", "true");
  });
});

describe("Ordering groups and dragging (#101)", () => {
  it("Move up / Move down in a group's menu reorders the groups, announced, focus kept on the group", async () => {
    const requests = api({ groups: THREE });
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));

    await user.click(await within(conversations()).findByRole("button", { name: "Options for group Arrears" }));
    expect(screen.queryByRole("menuitem", { name: "Move up" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Move down" }));

    await waitFor(() => expect(groupNames()).toEqual(["Renewals", "Arrears", "Works", "Recent conversations"]));
    expect(announced()).toHaveTextContent("Moved group Arrears to position 2 of 4");
    expect(screen.getByRole("button", { name: "Options for group Arrears" })).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Options for group Works" }));
    await user.click(screen.getByRole("menuitem", { name: "Move up" }));

    await waitFor(() => expect(groupNames()).toEqual(["Renewals", "Works", "Arrears", "Recent conversations"]));
    expect(requests).toEqual(["ORDER g2,g1,g3,recent", "ORDER g2,g3,g1,recent"]);
  });

  it("a refused reorder is shown and the sidebar reloads the groups", async () => {
    api({ groups: THREE, refuseOrder: true });
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));

    await user.click(await within(conversations()).findByRole("button", { name: "Options for group Arrears" }));
    await user.click(screen.getByRole("menuitem", { name: "Move down" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Your groups have changed");
    expect(groupNames()).toEqual(["Arrears", "Renewals", "Works", "Recent conversations"]);
  });

  it("dragging a conversation onto a group moves it there, without opening it; onto Recent takes it out", async () => {
    const requests = api({ groups: [{ group_id: "g1", name: "Arrears" }] });
    render(inShell(<p>screen</p>));
    const conversation = await within(conversations()).findByRole("button", { name: "Arrears for Cendana" });

    drag(conversation, screen.getByRole("button", { name: /^Arrears, / }));

    await waitFor(() => expect(titles(group("Arrears"))).toEqual(["Arrears for Cendana"]));
    expect(announced()).toHaveTextContent("Moved Arrears for Cendana to Arrears");
    expect(navigation.push).not.toHaveBeenCalled();

    drag(within(group("Arrears")).getByRole("button", { name: "Arrears for Cendana" }), screen.getByRole("button", { name: /^Recent conversations, / }));

    await waitFor(() => expect(titles(recent())).toContain("Arrears for Cendana"));
    expect(announced()).toHaveTextContent("Moved Arrears for Cendana to Recent");
    expect(requests).toEqual(["MOVE t8 g1", "MOVE t8 null"]);
  });

  it("highlights where a dragged conversation can go while it is dragged", async () => {
    api({ groups: [{ group_id: "g1", name: "Arrears" }, { group_id: "g2", name: "Renewals" }] });
    render(inShell(<p>screen</p>));
    const conversation = await within(conversations()).findByRole("button", { name: "Arrears for Cendana" });
    const arrears = screen.getByRole("button", { name: /^Arrears, / }).closest("[data-drop]")!;
    const renewals = screen.getByRole("button", { name: /^Renewals, / }).closest("[data-drop]")!;

    const end = drag(conversation, screen.getByRole("button", { name: /^Arrears, / }), { drop: false });

    expect(arrears).toHaveAttribute("data-drop", "over");
    expect(renewals).toHaveAttribute("data-drop", "available");
    end();
    expect(arrears).toHaveAttribute("data-drop", "none");
  });

  it("dragging a group onto another puts it in that group's place", async () => {
    const requests = api({ groups: THREE });
    render(inShell(<p>screen</p>));
    const works = await within(conversations()).findByRole("button", { name: /^Works, / });

    drag(works, screen.getByRole("button", { name: /^Arrears, / }));

    await waitFor(() => expect(groupNames()).toEqual(["Works", "Arrears", "Renewals", "Recent conversations"]));
    expect(announced()).toHaveTextContent("Moved group Works to position 1 of 4");
    expect(requests).toEqual(["ORDER g3,g1,g2,recent"]);
  });

  it("dragging a group down onto another puts it in that group's place, below the ones it passed", async () => {
    const requests = api({ groups: THREE });
    render(inShell(<p>screen</p>));
    const arrears = await within(conversations()).findByRole("button", { name: /^Arrears, / });

    drag(arrears, screen.getByRole("button", { name: /^Works, / }));

    await waitFor(() => expect(groupNames()).toEqual(["Renewals", "Works", "Arrears", "Recent conversations"]));
    expect(announced()).toHaveTextContent("Moved group Arrears to position 3 of 4");
    expect(requests).toEqual(["ORDER g2,g3,g1,recent"]);
  });

  it("a dragged row carries no text, so dropping it on a text field types nothing there", async () => {
    api();
    render(inShell(<p>screen</p>));
    const conversation = await within(conversations()).findByRole("button", { name: "Arrears for Cendana" });
    const types: string[][] = [];
    const data = new Map<string, string>();
    fireEvent.dragStart(conversation, {
      dataTransfer: { setData: (t: string, v: string) => void data.set(t, v), effectAllowed: "all", dropEffect: "none" },
    });
    types.push([...data.keys()]);

    expect(types).toEqual([["application/x-plg-sidebar-row"]]);
  });
});


describe("Recent conversations among the groups (#130)", () => {
  const options = () => screen.getByRole("button", { name: "Options for Recent conversations" });
  const menuItems = () => within(screen.getByRole("menu", { name: "Recent conversations" })).getAllByRole("menuitem").map((i) => i.textContent);

  it("sits at its place in the officer's order, among the groups", async () => {
    api({ groups: THREE, recent: 1 });
    render(inShell(<p>screen</p>));

    await within(conversations()).findByRole("button", { name: "Recent conversations, 2 conversations" });
    expect(groupNames()).toEqual(["Arrears", "Recent conversations", "Renewals", "Works"]);
    expect(screen.getByRole("heading", { level: 3, name: "Recent conversations, 2 conversations" })).toBeInTheDocument();
  });

  it("Move up / Move down in its menu moves it among the groups, announced, focus kept on it; it has no Rename, Pin or Delete", async () => {
    const requests = api({ groups: THREE });
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));
    await within(conversations()).findByRole("button", { name: "Recent conversations, 2 conversations" });

    await user.click(options());
    expect(menuItems()).toEqual(["Move up"]);
    await user.click(screen.getByRole("menuitem", { name: "Move up" }));

    await waitFor(() => expect(groupNames()).toEqual(["Arrears", "Renewals", "Recent conversations", "Works"]));
    expect(announced()).toHaveTextContent("Moved Recent conversations to position 3 of 4");
    expect(options()).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(menuItems()).toEqual(["Move up", "Move down"]);
    await user.keyboard("{ArrowDown}{Enter}");

    await waitFor(() => expect(groupNames()).toEqual(["Arrears", "Renewals", "Works", "Recent conversations"]));
    expect(announced()).toHaveTextContent("Moved Recent conversations to position 4 of 4");
    expect(options()).toHaveFocus();
    expect(requests).toEqual(["ORDER g1,g2,recent,g3", "ORDER g1,g2,g3,recent"]);
  });

  it("has no Options while there is no group to move it past", async () => {
    api();
    render(inShell(<p>screen</p>));

    await within(conversations()).findByRole("button", { name: "Recent conversations, 2 conversations" });
    expect(screen.queryByRole("button", { name: "Options for Recent conversations" })).toBeNull();
    expect(groupNames()).toEqual(["Recent conversations"]);
  });

  it("pinned groups keep their slots in the order as Recent moves", async () => {
    const requests = api({
      groups: [{ group_id: "g1", name: "Pinned group", pinned: 0 }, { group_id: "g2", name: "Arrears" }, { group_id: "g3", name: "Works" }],
    });
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));
    await within(conversations()).findByRole("button", { name: "Recent conversations, 2 conversations" });

    await user.click(options());
    await user.click(screen.getByRole("menuitem", { name: "Move up" }));

    await waitFor(() => expect(groupNames()).toEqual(["Arrears", "Recent conversations", "Works"]));
    expect(announced()).toHaveTextContent("Moved Recent conversations to position 2 of 3");
    expect(requests).toEqual(["ORDER g1,g2,recent,g3"]);
  });

  it("is dragged onto a group to take its place; a group dragged onto it takes Recent's place", async () => {
    const requests = api({ groups: THREE });
    render(inShell(<p>screen</p>));
    const recentToggle = await within(conversations()).findByRole("button", { name: "Recent conversations, 2 conversations" });
    const arrears = screen.getByRole("button", { name: /^Arrears, / });

    const end = drag(recentToggle, arrears, { drop: false });
    expect(arrears.closest("[data-drop]")).toHaveAttribute("data-drop", "over");
    expect(screen.getByRole("button", { name: /^Works, / }).closest("[data-drop]")).toHaveAttribute("data-drop", "available");
    expect(recentToggle.closest("[data-drop]")).toHaveAttribute("data-drop", "none");
    end();
    drag(recentToggle, arrears);

    await waitFor(() => expect(groupNames()).toEqual(["Recent conversations", "Arrears", "Renewals", "Works"]));
    expect(announced()).toHaveTextContent("Moved Recent conversations to position 1 of 4");

    drag(screen.getByRole("button", { name: /^Works, / }), screen.getByRole("button", { name: /^Recent conversations, / }));

    await waitFor(() => expect(groupNames()).toEqual(["Works", "Recent conversations", "Arrears", "Renewals"]));
    expect(announced()).toHaveTextContent("Moved group Works to position 1 of 4");
    expect(requests).toEqual(["ORDER recent,g1,g2,g3", "ORDER g3,recent,g1,g2"]);
  });

  it.each([
    { groups: [THREE[0]], recent: 1, order: ["Arrears", "Works", "Recent conversations"] }, // last: it stays last
    { groups: [THREE[0]], recent: 0, order: ["Recent conversations", "Arrears", "Works"] },
    // Last under Groups, a pinned group's slot after it: still last there.
    { groups: [THREE[0], { group_id: "g9", name: "Pinned group", pinned: 0 }], recent: 1, order: ["Arrears", "Works", "Recent conversations"] },
  ])("a new group goes last, above Recent when Recent is last under Groups ($order)", async ({ groups, recent, order }) => {
    api({ groups, recent });
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));
    await within(conversations()).findByRole("button", { name: "Recent conversations, 2 conversations" });

    await user.click(screen.getByRole("button", { name: "New group" }));
    await user.keyboard("Works{Enter}");

    expect(await screen.findByRole("button", { name: "Works, 0 conversations" })).toBeInTheDocument();
    expect(groupNames()).toEqual(order);
  });
});
