import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type OfficerSettings } from "@/lib/settings";
import { server, settingsSaves } from "@/test/msw";
import { inShell, OFFICER } from "@/test/shell";
import { approvalsFixture } from "@/test/sse";

const navigation = vi.hoisted(() => ({ pathname: "/library", push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ push: navigation.push, refresh: navigation.refresh }),
}));

const PENDING = approvalsFixture("pending.json");
const WORKSPACE = ["Approvals", "Tasks", "Document check", "Library", "Memory"];

/** plg-api's conversations and the approvals waiting for the officer; the settings saves are recorded. */
function api({ approvals = [] as unknown[] } = {}) {
  server.use(
    http.get("/api/threads", () => HttpResponse.json([])),
    http.get("/api/groups", () => HttpResponse.json({ groups: [], recent: 0 })),
    http.get("/api/approvals", () => HttpResponse.json(approvals)),
  );
  return settingsSaves();
}

const main = () => screen.getByRole("navigation", { name: "Main" });

beforeEach(() => {
  sessionStorage.clear();
  navigation.pathname = "/library";
  navigation.push.mockReset();
});

describe("The Workspace group (#129)", () => {
  it("holds the five screens under a Workspace heading, with no Ask link; it folds them, saved for the officer", async () => {
    const saves = api();
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));
    const toggle = within(main()).getByRole("button", { name: "Workspace" });
    expect(within(main()).getByRole("heading", { level: 2, name: "Workspace" })).toContainElement(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(within(main()).getAllByRole("link").map((link) => link.textContent)).toEqual(WORKSPACE);
    expect(screen.queryByRole("link", { name: "Ask" })).toBeNull();

    await user.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(within(main()).queryAllByRole("link")).toEqual([]);
    await waitFor(() => expect(saves).toEqual([{ folded_sections: ["workspace"] }]), { timeout: 3000 });

    await user.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(within(main()).getAllByRole("link").map((link) => link.textContent)).toEqual(WORKSPACE);
    await waitFor(() => expect(saves).toEqual([{ folded_sections: ["workspace"] }, { folded_sections: [] }]), { timeout: 3000 });
  });

  it("folded, its heading counts the approvals waiting as a red number, named and hinted in the same words; unfolded, Approvals counts them", async () => {
    api({ approvals: PENDING });
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));
    const approvals = within(main()).getByRole("link", { name: /^Approvals/ });
    await waitFor(() => expect(approvals).toHaveAccessibleName("Approvals, 3 pending"));
    const toggle = within(main()).getByRole("button", { name: "Workspace" });
    expect(screen.queryByRole("tooltip", { name: /pending approvals/ })).toBeNull();

    await user.click(toggle);

    expect(toggle).toHaveAccessibleName("Workspace, 3 pending approvals");
    // The tooltip is beside the heading, not in it: the heading never reads its words twice.
    expect(within(main()).getByRole("heading", { level: 2 })).toHaveAccessibleName("Workspace, 3 pending approvals");
    expect(within(toggle).getByText("3")).toBeVisible();
    expect(screen.getByRole("tooltip", { name: "3 pending approvals" })).toHaveTextContent(/^3 pending approvals$/);

    await user.click(toggle);

    expect(toggle).toHaveAccessibleName("Workspace");
    expect(within(toggle).queryByText("3")).toBeNull();
    expect(screen.queryByRole("tooltip", { name: /pending approvals/ })).toBeNull();
    expect(within(main()).getByRole("link", { name: "Approvals, 3 pending" })).toBeInTheDocument();
  });

  it("says 1 pending approval for one", async () => {
    api({ approvals: PENDING.slice(0, 1) });
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));
    await waitFor(() => expect(within(main()).getByRole("link", { name: /^Approvals/ })).toHaveAccessibleName("Approvals, 1 pending"));

    await user.click(within(main()).getByRole("button", { name: "Workspace" }));

    expect(within(main()).getByRole("button", { name: "Workspace, 1 pending approval" })).toBeInTheDocument();
    expect(screen.getByRole("tooltip", { name: "1 pending approval" })).toBeInTheDocument();
  });

  it("folded with nothing waiting, its heading shows no count", async () => {
    let asked = 0;
    api();
    server.use(
      http.get("/api/approvals", () => {
        asked++;
        return HttpResponse.json([]);
      }),
    );
    const user = userEvent.setup();
    render(inShell(<p>screen</p>));
    await waitFor(() => expect(asked).toBe(1));

    await user.click(within(main()).getByRole("button", { name: "Workspace" }));

    const toggle = within(main()).getByRole("button", { name: "Workspace", expanded: false });
    expect(toggle).toHaveTextContent(/^Workspace$/);
    expect(screen.queryByRole("tooltip", { name: /pending/ })).toBeNull();
  });

  it("is folded from the first render as the officer's settings say, the count shown once the approvals are listed", async () => {
    api({ approvals: PENDING });
    const folds = { ...DEFAULT_SETTINGS, folded_sections: ["workspace"] } satisfies OfficerSettings;
    server.use(http.get("/api/settings", () => HttpResponse.json(folds)));
    render(inShell(<p>screen</p>, OFFICER, folds));

    const toggle = within(main()).getByRole("button", { name: /^Workspace/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(within(main()).queryAllByRole("link")).toEqual([]);
    await waitFor(() => expect(toggle).toHaveAccessibleName("Workspace, 3 pending approvals"));
  });
});
