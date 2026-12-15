import { mockIPC } from "@tauri-apps/api/mocks";
import { confirm, open } from "@tauri-apps/plugin-dialog";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { loadUserConfig, useUIStore } from "@/state/ui";
import { DEFAULT_KEYBINDINGS } from "@/modules/config/keybindings";
import { Settings } from "@/ui/overlays/Settings";
import { useCliStatus } from "@/ui/overlays/settings/useCliStatus";

vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "linux" }));
vi.mock("@/ui/overlays/useAppUpdate", () => ({
  useAppUpdate: () => ({
    appVersion: "2.0.1", updateStatus: "current", updateVersion: "", updateProgress: null,
    canInstallUpdate: false, checkForUpdates: vi.fn(), installUpdate: vi.fn(),
  }),
}));

beforeEach(() => {
  mockIPC((command) => command === "resolve_all_bins" ? [] : undefined);
  useUIStore.setState({ configPath: "/private/config.json", configError: null });
  vi.mocked(confirm).mockReset();
  vi.mocked(open).mockReset();
});

test("each settings tab shows only its own page", () => {
  render(<Settings onClose={() => {}} />);

  const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent);
  expect(tabs).toEqual(["General", "Appearance", "Terminal", "SSH & transfers", "CLI tools", "About Tunara"]);
  expect(screen.queryByRole("button", { name: "Advanced" })).toBeNull();

  // General opens first and holds language, shortcuts and the config file.
  expect(screen.getByRole("tab", { name: "General" }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("radiogroup", { name: "Language" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Open config file" })).toBeTruthy();
  expect(screen.queryByRole("radiogroup", { name: "Theme" })).toBeNull();

  fireEvent.click(screen.getByRole("tab", { name: "Appearance" }));
  expect(screen.getByRole("radiogroup", { name: "Theme" })).toBeTruthy();
  expect(screen.getByRole("switch", { name: "Nerd Font" })).toBeTruthy();
  expect(screen.getByRole("figure", { name: "Terminal preview" })).toBeTruthy();
  expect(screen.queryByRole("radiogroup", { name: "Language" })).toBeNull();

  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
  expect(screen.getByRole("radiogroup", { name: "Renderer" })).toBeTruthy();
  expect(screen.getAllByRole("switch", { name: "Screen reader mode" })).toHaveLength(1);
  expect(screen.queryByRole("radiogroup", { name: "External editor" })).toBeNull();

  // Arrow keys move between tabs like any tab list.
  const terminal = screen.getByRole("tab", { name: "Terminal" });
  fireEvent.keyDown(terminal, { key: "ArrowDown" });
  expect(screen.getByRole("tab", { name: "SSH & transfers" }).getAttribute("aria-selected")).toBe("true");
});

test("folder selection and Home reset persist through config loads", async () => {
  const folder = "/home/ubuntu/My Project";
  let saved = { appearance: {}, keybindings: {} };
  mockIPC((command, payload) => {
    if (command === "resolve_all_bins") return [];
    if (command === "save_config") saved = (payload as { config: typeof saved }).config;
    if (command === "load_config") return { path: "/config.toml", config: saved, error: null };
    return undefined;
  });
  await loadUserConfig();
  vi.mocked(open).mockResolvedValueOnce(folder).mockResolvedValueOnce(null);
  try {
    render(<Settings onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Choose default folder: Home folder" }));
    await screen.findByRole("button", { name: `Choose default folder: ${folder}` });
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ directory: true, multiple: false }));
    await waitFor(() => expect(saved.appearance).toMatchObject({ default_terminal_folder: folder }));

    await act(loadUserConfig);
    const chooser = screen.getByRole("button", { name: `Choose default folder: ${folder}` });
    await act(async () => { fireEvent.click(chooser); });
    expect(useUIStore.getState().defaultTerminalFolder).toBe(folder);

    fireEvent.click(screen.getByRole("button", { name: "Reset to Home" }));
    await waitFor(() => expect(saved.appearance).toMatchObject({ default_terminal_folder: "" }));
    await act(loadUserConfig);
    expect(screen.getByRole("button", { name: "Choose default folder: Home folder" })).toBeTruthy();
  } finally {
    useUIStore.setState({ configLoaded: false });
  }
});

test("failed override reset and config open show inline generic alerts", async () => {
  mockIPC((command) => {
    if (command === "resolve_all_bins") return [];
    if (command === "clear_bin_overrides") throw new Error("sensitive backend detail");
    if (command === "open_config_file") throw new Error("sensitive path detail");
    return undefined;
  });
  vi.mocked(confirm).mockResolvedValue(true);
  render(<Settings onClose={() => {}} />);

  fireEvent.click(screen.getByRole("button", { name: "Open config file" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Could not open the config file.");

  fireEvent.click(screen.getByRole("tab", { name: "CLI tools" }));
  fireEvent.click(screen.getByRole("button", { name: "Reset all custom paths" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Could not reset custom CLI paths. Try again.");
  expect(document.body.textContent).not.toContain("sensitive");
});

test("CLI path write failure is reported and clears on a successful retry", async () => {
  let failing = true;
  mockIPC((command) => {
    if (command === "resolve_all_bins") return [];
    if (command === "set_bin_override" && failing) throw new Error("write failed");
    return undefined;
  });
  const { result } = renderHook(() => useCliStatus());
  act(() => result.current.applyOverride("CC", "claude", "/bin/claude"));
  await waitFor(() => expect(result.current.overrideError).toBe(true));
  failing = false;
  act(() => result.current.applyOverride("CC", "claude", "/bin/claude"));
  await waitFor(() => expect(result.current.overrideError).toBe(false));
});

test("deep links from before the tabbed layout open the matching tab", async () => {
  const { settingsTabFor } = await import("@/ui/overlays/Settings");
  expect(settingsTabFor("about")).toBe("about");
  expect(settingsTabFor("appearance-options")).toBe("appearance");
  expect(settingsTabFor("advanced")).toBe("cli");
  expect(settingsTabFor("unknown")).toBeNull();
});

test("shortcuts are recorded in place and conflicts are refused", () => {
  useUIStore.setState({ keybindings: { ...DEFAULT_KEYBINDINGS } });
  const onClose = vi.fn();
  render(<Settings onClose={onClose} />);

  const newTerminal = screen.getByRole("button", { name: /^New terminal: .*Click, then press new keys$/ });
  fireEvent.click(newTerminal);
  expect(newTerminal.textContent).toBe("Press the new shortcut…");

  // Ctrl+Shift+K is the command palette on Linux, so it is refused and nothing changes.
  fireEvent.keyDown(newTerminal, { key: "k", ctrlKey: true, shiftKey: true });
  expect(screen.getByRole("alert").textContent).toBe("Already used by “Command palette”");
  expect(useUIStore.getState().keybindings.newTerminal).toBe(DEFAULT_KEYBINDINGS.newTerminal);

  // A free chord is stored in the portable Mod form.
  fireEvent.keyDown(newTerminal, { key: "Shift", ctrlKey: true, shiftKey: true });
  fireEvent.keyDown(newTerminal, { key: "y", ctrlKey: true, shiftKey: true });
  expect(useUIStore.getState().keybindings.newTerminal).toBe("Mod+Shift+Y");
  expect(screen.queryByRole("alert")).toBeNull();

  // Escape cancels recording without closing Settings, and Reset restores the default.
  fireEvent.click(newTerminal);
  fireEvent.keyDown(newTerminal, { key: "Escape" });
  expect(onClose).not.toHaveBeenCalled();
  expect(useUIStore.getState().keybindings.newTerminal).toBe("Mod+Shift+Y");
  fireEvent.click(screen.getByRole("button", { name: "Reset" }));
  expect(useUIStore.getState().keybindings.newTerminal).toBe(DEFAULT_KEYBINDINGS.newTerminal);
});
