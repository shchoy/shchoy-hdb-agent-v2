import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsScreen } from "@/app/settings/SettingsScreen";
import { DEFAULT_SETTINGS, type OfficerSettings } from "@/lib/settings";
import { chatTextOf } from "@/test/chatText";
import { server } from "@/test/msw";
import { inShell, OFFICER } from "@/test/shell";

vi.mock("next/navigation", () => ({
  usePathname: () => "/settings",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

/** What the officer saved in plg-api (the background check's reply), and every save the screen sent. */
function settingsApi(
  saved: Partial<OfficerSettings> = {},
  saveReply: () => Response = () => HttpResponse.json({ ...DEFAULT_SETTINGS, ...saved }),
) {
  const sent: unknown[] = [];
  server.use(
    http.get("/api/threads", () => HttpResponse.json([])),
    http.get("/api/approvals", () => HttpResponse.json([])),
    http.get("/api/settings", () => HttpResponse.json({ ...DEFAULT_SETTINGS, ...saved })),
    http.patch("/api/settings", async ({ request }) => {
      sent.push(await request.json());
      return saveReply();
    }),
  );
  return sent;
}

const theme = () => document.documentElement.dataset.theme;
const choice = (name: "Light" | "Dark" | "System") => screen.getByRole("radio", { name });
const scheme = () => document.documentElement.dataset.colorScheme;

beforeEach(() => {
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.colorScheme;
});

describe("Settings screen (#123)", () => {
  it("holds the theme choice, showing the officer's saved one; the sidebar no longer does", async () => {
    settingsApi({ theme: "dark" });
    render(inShell(<SettingsScreen />, OFFICER, { ...DEFAULT_SETTINGS, theme: "dark" }));

    const group = screen.getByRole("radiogroup", { name: "Theme" });
    expect(screen.getByRole("main")).toContainElement(group);
    expect(within(screen.getByRole("navigation", { name: "Main" })).queryByRole("radiogroup")).toBeNull();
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
    settingsApi({ theme: "dark", color_scheme: "graphite" });
    render(inShell(<SettingsScreen />, OFFICER, { ...DEFAULT_SETTINGS, theme: "light" }));

    expect(theme()).toBe("light"); // the cookie copy, until plg-api answers
    expect(scheme()).toBe("orange");
    await waitFor(() => expect(theme()).toBe("dark"));
    expect(choice("Dark")).toBeChecked();
    expect(scheme()).toBe("graphite");
  });

  it("keeps the cookie copy, quietly, when plg-api can't be reached", async () => {
    settingsApi();
    server.use(http.get("/api/settings", () => HttpResponse.json({ detail: "plg-api is unavailable" }, { status: 502 })));
    render(inShell(<SettingsScreen />, OFFICER, { ...DEFAULT_SETTINGS, theme: "light" }));

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(theme()).toBe("light");
    expect(choice("Light")).toBeChecked();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says quietly that a save failed, and keeps the choice for now", async () => {
    settingsApi({}, () => HttpResponse.json({ detail: "plg-api is unavailable" }, { status: 502 }));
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
        return HttpResponse.json({ ...DEFAULT_SETTINGS, theme: "light" });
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

describe("Colour scheme (#125)", () => {
  const group = () => screen.getByRole("radiogroup", { name: "Colour" });
  const colour = (name: string) => within(group()).getByRole("radio", { name });

  it("offers five schemes, each named by its colour with a swatch of it; Orange, the default, first", async () => {
    settingsApi();
    render(inShell(<SettingsScreen />));

    expect(within(screen.getByRole("region", { name: "Appearance" })).getByRole("radiogroup", { name: "Colour" })).toBe(
      group(),
    );
    const radios = within(group()).getAllByRole("radio");
    expect(radios.map((radio) => radio.closest("label")?.textContent)).toEqual([
      "Orange",
      "Teal",
      "Blue",
      "Violet",
      "Graphite",
    ]);
    // Each swatch is painted by its own scheme's colours (globals.css), whatever the app's scheme.
    expect(radios.map((radio) => radio.closest("label")?.querySelector("[data-color-scheme]")?.getAttribute("data-color-scheme"))).toEqual(
      ["orange", "teal", "blue", "violet", "graphite"],
    );
    expect(colour("Orange")).toBeChecked();
    expect(scheme()).toBe("orange");
  });

  it("applies a scheme at once and saves it on its own: Light / Dark stays as chosen", async () => {
    const sent = settingsApi({ theme: "dark" });
    const user = userEvent.setup();
    render(inShell(<SettingsScreen />, OFFICER, { ...DEFAULT_SETTINGS, theme: "dark" }));

    await user.click(colour("Blue"));
    expect(scheme()).toBe("blue");
    expect(colour("Blue")).toBeChecked();
    await user.click(colour("Teal"));
    expect(scheme()).toBe("teal");

    await waitFor(() => expect(sent).toEqual([{ color_scheme: "blue" }, { color_scheme: "teal" }]));
    expect(theme()).toBe("dark");
    expect(choice("Dark")).toBeChecked();
  });

  it("shows the officer's saved scheme", async () => {
    settingsApi({ color_scheme: "violet" });
    render(inShell(<SettingsScreen />, OFFICER, { ...DEFAULT_SETTINGS, color_scheme: "violet" }));

    expect(colour("Violet")).toBeChecked();
    expect(scheme()).toBe("violet");
  });
});

describe("Conversation text (#124)", () => {
  const sizeGroup = () => screen.getByRole("group", { name: "Text size" });
  const shownSize = () => within(sizeGroup()).getByRole("status");
  const button = (name: "Smaller" | "Larger" | "Reset") => within(sizeGroup()).getByRole("button", { name });
  const preview = () => screen.getByRole("figure", { name: "Preview" });
  const font = (name: string) => within(screen.getByRole("radiogroup", { name: "Font" })).getByRole("radio", { name });

  it("steps the text size with Smaller and Larger, showing it, each disabled at its end; Reset returns to 100%", async () => {
    const sent = settingsApi();
    const user = userEvent.setup();
    render(inShell(<SettingsScreen />));

    expect(shownSize()).toHaveTextContent("100%");
    expect(button("Reset")).toHaveAttribute("aria-disabled", "true");
    for (const size of ["112.5%", "125%", "150%"]) {
      await user.click(button("Larger"));
      expect(shownSize()).toHaveTextContent(size);
    }
    expect(button("Larger")).toHaveAttribute("aria-disabled", "true");
    expect(button("Larger")).toHaveFocus(); // kept, so the keyboard can step back down
    await user.click(button("Larger"));
    expect(shownSize()).toHaveTextContent("150%");

    for (const size of ["125%", "112.5%", "100%", "87.5%"]) {
      await user.click(button("Smaller"));
      expect(shownSize()).toHaveTextContent(size);
    }
    expect(button("Smaller")).toHaveAttribute("aria-disabled", "true");
    expect(button("Larger")).not.toHaveAttribute("aria-disabled", "true");
    await user.click(button("Smaller"));
    expect(shownSize()).toHaveTextContent("87.5%");

    await user.click(button("Reset"));
    expect(shownSize()).toHaveTextContent("100%");
    expect(button("Reset")).toHaveAttribute("aria-disabled", "true");

    await waitFor(() =>
      expect(sent).toEqual(
        [112.5, 125, 150, 125, 112.5, 100, 87.5, 100].map((chat_text_size) => ({ chat_text_size })),
      ),
    );
  });

  it("offers five fonts, Hanken Grotesk first; a choice is saved on its own", async () => {
    const sent = settingsApi();
    const user = userEvent.setup();
    render(inShell(<SettingsScreen />));

    const fonts = within(screen.getByRole("radiogroup", { name: "Font" })).getAllByRole("radio");
    expect(fonts.map((radio) => radio.closest("label")?.textContent)).toEqual([
      "Hanken Grotesk",
      "System sans",
      "Serif",
      "Rounded",
      "Monospace",
    ]);
    expect(font("Hanken Grotesk")).toBeChecked();

    await user.click(font("Serif"));
    await user.click(font("Monospace"));

    expect(font("Monospace")).toBeChecked();
    await waitFor(() => expect(sent).toEqual([{ chat_font: "serif" }, { chat_font: "mono" }]));
  });

  it("shows the chosen size and font in a preview sentence as they change", async () => {
    settingsApi();
    const user = userEvent.setup();
    render(inShell(<SettingsScreen />));

    expect(preview()).toHaveTextContent(/letter of demand/);
    expect(chatTextOf(within(preview()).getByText(/letter of demand/))).toEqual({ size: "100", font: "hanken" });

    await user.click(button("Larger"));
    await user.click(font("Rounded"));

    expect(chatTextOf(within(preview()).getByText(/letter of demand/))).toEqual({ size: "112.5", font: "rounded" });
  });

  it("shows the officer's saved size and font; the rest of the Settings screen and the sidebar keep theirs", async () => {
    settingsApi({ chat_text_size: 125, chat_font: "mono" });
    render(inShell(<SettingsScreen />, OFFICER, { ...DEFAULT_SETTINGS, chat_text_size: 125, chat_font: "mono" }));

    expect(shownSize()).toHaveTextContent("125%");
    expect(font("Monospace")).toBeChecked();
    expect(chatTextOf(within(preview()).getByText(/letter of demand/))).toEqual({ size: "125", font: "mono" });
    expect(chatTextOf(sizeGroup())).toBeNull();
    expect(chatTextOf(screen.getByRole("navigation", { name: "Main" }))).toBeNull();
  });
});
