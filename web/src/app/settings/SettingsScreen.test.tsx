import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsScreen } from "@/app/settings/SettingsScreen";
import { server } from "@/test/msw";
import { inShell, OFFICER } from "@/test/shell";

vi.mock("next/navigation", () => ({
  usePathname: () => "/settings",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

/** What the officer saved in plg-api (the background check's reply), and every save the screen sent. */
function settingsApi(saved: { theme: string } = { theme: "system" }, saveReply: () => Response = () => HttpResponse.json(saved)) {
  const sent: unknown[] = [];
  server.use(
    http.get("/api/threads", () => HttpResponse.json([])),
    http.get("/api/approvals", () => HttpResponse.json([])),
    http.get("/api/settings", () => HttpResponse.json(saved)),
    http.patch("/api/settings", async ({ request }) => {
      sent.push(await request.json());
      return saveReply();
    }),
  );
  return sent;
}

const theme = () => document.documentElement.dataset.theme;
const choice = (name: "Light" | "Dark" | "System") => screen.getByRole("radio", { name });

beforeEach(() => {
  delete document.documentElement.dataset.theme;
});

describe("Settings screen (#123)", () => {
  it("holds the theme choice, showing the officer's saved one; the sidebar no longer does", async () => {
    settingsApi({ theme: "dark" });
    render(inShell(<SettingsScreen />, OFFICER, { theme: "dark" }));

    const [group] = screen.getAllByRole("radiogroup", { name: "Theme" });
    expect(screen.getAllByRole("radiogroup")).toHaveLength(1);
    expect(screen.getByRole("main")).toContainElement(group);
    expect(within(group).getAllByRole("radio").map((r) => r.getAttribute("value"))).toEqual(["light", "dark", "system"]);
    expect(choice("Dark")).toBeChecked();
    expect(theme()).toBe("dark");
  });

  it("applies a choice at once and saves it for the officer; System follows the OS again", async () => {
    const sent = settingsApi();
    const user = userEvent.setup();
    render(inShell(<SettingsScreen />));

    await user.click(choice("Dark"));
    expect(theme()).toBe("dark");
    await user.click(choice("System"));
    expect(theme()).toBeUndefined();

    await waitFor(() => expect(sent).toEqual([{ theme: "dark" }, { theme: "system" }]));
    expect(screen.getByRole("status", { name: "Settings updates" })).toBeEmptyDOMElement();
  });

  it("applies settings changed in another browser once the background check returns", async () => {
    settingsApi({ theme: "dark" });
    render(inShell(<SettingsScreen />, OFFICER, { theme: "light" }));

    expect(theme()).toBe("light"); // the cookie copy, until plg-api answers
    await waitFor(() => expect(theme()).toBe("dark"));
    expect(choice("Dark")).toBeChecked();
  });

  it("keeps the cookie copy, quietly, when plg-api can't be reached", async () => {
    settingsApi();
    server.use(http.get("/api/settings", () => HttpResponse.json({ detail: "plg-api is unavailable" }, { status: 502 })));
    render(inShell(<SettingsScreen />, OFFICER, { theme: "light" }));

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(theme()).toBe("light");
    expect(choice("Light")).toBeChecked();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says quietly that a save failed, and keeps the choice for now", async () => {
    settingsApi({ theme: "system" }, () => HttpResponse.json({ detail: "plg-api is unavailable" }, { status: 502 }));
    const user = userEvent.setup();
    render(inShell(<SettingsScreen />));

    await user.click(choice("Dark"));

    const status = screen.getByRole("status", { name: "Settings updates" });
    await waitFor(() => expect(status).toHaveTextContent("Couldn't save settings"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(theme()).toBe("dark");
    expect(choice("Dark")).toBeChecked();
  });

  it("keeps a choice made before the background check returns", async () => {
    settingsApi({ theme: "light" });
    let answer = () => {};
    server.use(
      http.get("/api/settings", async () => {
        await new Promise<void>((resolve) => (answer = resolve));
        return HttpResponse.json({ theme: "light" });
      }),
    );
    const user = userEvent.setup();
    render(inShell(<SettingsScreen />));

    await user.click(choice("Dark"));
    answer();

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(theme()).toBe("dark");
    expect(choice("Dark")).toBeChecked();
  });
});
