import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { DEFAULT_SETTINGS, sanitizeChromeFade, useUIStore } from "@/state/ui";
import { useChromeFade } from "@/app/useChromeFade";
import { EverydayAppearance } from "@/ui/overlays/settings/EverydayAppearance";
import { useNativeContextMenuGuard } from "@/app/useNativeContextMenuGuard";
import { Titlebar } from "@/ui/Titlebar";
import { CommandPalette } from "@/ui/overlays/CommandPalette";
import type { Session } from "@/ui/types";
import { useSessionsStore } from "@/state/sessions";

vi.mock("@/ui/lib/current-window", () => ({ tryGetCurrentWindow: () => null }));

function ContextMenuGuardHarness({
  onContextMenu,
  onMouseDown,
  onMouseUp,
}: {
  onContextMenu: () => void;
  onMouseDown: () => void;
  onMouseUp: () => void;
}) {
  useNativeContextMenuGuard();
  return (
    <div data-testid="workspace-chrome" onContextMenu={onContextMenu}>
      <div
        data-testid="terminal-surface"
        data-terminal-canvas
        onMouseDown={onMouseDown}
        onMouseUp={onMouseUp}
      />
      <div data-testid="file-tree-item" data-explorer-item />
      <textarea data-testid="editor" defaultValue="draft" />
      <a data-testid="link" href="https://example.com">example</a>
    </div>
  );
}

test("native chrome menus are suppressed without consuming component contextmenu events", () => {
  const onContextMenu = vi.fn();
  const onMouseDown = vi.fn();
  const onMouseUp = vi.fn();
  render(<ContextMenuGuardHarness onContextMenu={onContextMenu} onMouseDown={onMouseDown} onMouseUp={onMouseUp} />);
  const surface = screen.getByTestId("terminal-surface");

  const chromeMenu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
  screen.getByTestId("workspace-chrome").dispatchEvent(chromeMenu);
  expect(chromeMenu.defaultPrevented).toBe(true);
  expect(onContextMenu).toHaveBeenCalledTimes(1);

  const workspaceMenu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
  surface.dispatchEvent(workspaceMenu);
  expect(workspaceMenu.defaultPrevented).toBe(true);
  expect(onContextMenu).toHaveBeenCalledTimes(2);

  const treeMenu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
  screen.getByTestId("file-tree-item").dispatchEvent(treeMenu);
  expect(treeMenu.defaultPrevented).toBe(true);
  expect(onContextMenu).toHaveBeenCalledTimes(3);

  for (const testId of ["editor", "link"]) {
    const nativeMenu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
    screen.getByTestId(testId).dispatchEvent(nativeMenu);
    expect(nativeMenu.defaultPrevented).toBe(false);
  }

  const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 2 });
  const up = new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 2 });
  surface.dispatchEvent(down);
  surface.dispatchEvent(up);
  expect(down.defaultPrevented).toBe(false);
  expect(up.defaultPrevented).toBe(false);
  expect(onMouseDown).toHaveBeenCalledOnce();
  expect(onMouseUp).toHaveBeenCalledOnce();
});

test("opening SSH does not depend on a presentation-mode restore", () => {
  useUIStore.setState({ mainSurface: "terminal", overlay: null, sshPrefill: null });
  useUIStore.getState().openSshConnect({ user: "deploy", host: "example.com", port: 22 });
  expect(useUIStore.getState()).toMatchObject({
    overlay: "ssh",
    sshPrefill: { user: "deploy", host: "example.com", port: 22 },
  });
});

test("titlebar offers persistent settings without Pure Mode", () => {
  render(
    <Titlebar
      sessions={[]}
      panelVisible={false}
      sidebarVisible
      onToggleSidebar={() => {}}
      onTogglePanel={() => {}}
      onSelectSession={() => {}}
      onCloseSession={() => {}}
      onNewTerminal={() => {}}
      onNewTerminalInDirectory={() => {}}
      onOpenSettings={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  expect(screen.queryByRole("menuitem", { name: /Pure Mode/ })).toBeNull();
  expect(screen.getByRole("button", { name: "Settings" })).toBeTruthy();
});

test("command palette keeps mouse-free terminal recovery actions", () => {
  const session: Session = {
    id: "palette-terminal",
    title: "Palette terminal",
    dir: "/tmp",
    branch: "",
    runState: "idle",
    updatedAt: 1,
  };
  useSessionsStore.setState({ sessions: [session], activeSessionId: session.id });
  useUIStore.setState({ overlay: "command-palette" });
  render(<CommandPalette onClose={() => useUIStore.getState().setOverlay(null)} />);

  expect(screen.getByText("New terminal")).toBeTruthy();
  expect(screen.queryByText("Enter Pure Mode")).toBeNull();
  expect(screen.queryByText("Exit Pure Mode")).toBeNull();

  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "Copy terminal selection" } });
  expect(screen.getByText("Copy terminal selection")).toBeTruthy();
  fireEvent.change(input, { target: { value: "Safe paste into terminal" } });
  expect(screen.getByText("Safe paste into terminal")).toBeTruthy();
  fireEvent.change(input, { target: { value: "Open terminal shortcut menu" } });
  expect(screen.getByText("Open terminal shortcut menu")).toBeTruthy();
});

function ChromeFadeHarness() {
  useChromeFade();
  return null;
}

test("Chrome Fade defaults to Soft Mist, projects onto <html> and wakes while an overlay is open", () => {
  expect(DEFAULT_SETTINGS.chromeFade).toBe("mist");
  expect(sanitizeChromeFade("bogus")).toBe("mist");
  useUIStore.setState({ chromeFade: "mist", overlay: null });
  render(<ChromeFadeHarness />);
  const root = document.documentElement;
  expect(root.dataset.chromeFade).toBe("mist");
  expect(root.dataset.chromeAwake).toBeUndefined();

  act(() => useUIStore.getState().setOverlay("command-palette"));
  expect(root.dataset.chromeAwake).toBe("");
  act(() => useUIStore.getState().setOverlay(null));
  expect(root.dataset.chromeAwake).toBeUndefined();

  act(() => useUIStore.getState().setChromeFade("zen"));
  expect(root.dataset.chromeFade).toBe("zen");
  act(() => useUIStore.getState().setChromeFade("nonsense" as never));
  expect(root.dataset.chromeFade).toBe("mist");
});

test("Settings → Appearance switches Chrome Fade between its three modes", async () => {
  useUIStore.setState({ chromeFade: "mist" });
  render(<EverydayAppearance />);
  const group = screen.getByRole("radiogroup", { name: "Chrome fade" });
  const options = within(group).getAllByRole("radio").map((radio) => radio.textContent);
  expect(options).toEqual(["Soft Mist", "Pure Zen", "Off"]);
  expect(within(group).getByRole("radio", { name: "Soft Mist" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(within(group).getByRole("radio", { name: "Off" }));
  expect(useUIStore.getState().chromeFade).toBe("off");
  fireEvent.click(within(group).getByRole("radio", { name: "Pure Zen" }));
  expect(useUIStore.getState().chromeFade).toBe("zen");
  act(() => useUIStore.getState().resetAppearance());
  expect(useUIStore.getState().chromeFade).toBe("mist");
});
