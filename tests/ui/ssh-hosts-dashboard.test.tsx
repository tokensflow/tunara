import { mockIPC } from "@tauri-apps/api/mocks";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { useSessionsStore } from "@/state/sessions";
import { useUIStore } from "@/state/ui";
import { SshHostsDashboard } from "@/ui/SshHostsDashboard";
import type { Session } from "@/ui/types";

const savedHost = {
  id: "production",
  label: "Production API",
  host: "api.example.com",
  port: 2222,
  user: "deploy",
  auth_method: "agent",
  identity_file: "",
};

/** The card container: the details hit area is one button inside it, beside the action buttons. */
function cardFor(name: string): HTMLElement {
  return screen.getByRole("button", { name: `View ${name} host details` }).closest("article") as HTMLElement;
}

function detail() {
  return within(screen.getByRole("complementary", { name: "Host details" }));
}

function mockHosts(commands: string[] = []) {
  mockIPC((command) => {
    commands.push(command);
    if (command === "ssh_hosts_load") return [savedHost];
    if (command === "ssh_hosts_import_config") return { imported: [], skipped: 0, diagnostics: [] };
    throw new Error(`unexpected command: ${command}`);
  });
}

test("saved hosts expose compact connection details without monitoring IPC", async () => {
  const commands: string[] = [];
  mockHosts(commands);
  render(<SshHostsDashboard sessions={[]} />);

  const card = await screen.findByRole("button", { name: "View Production API host details" });
  // Title and endpoint each appear once: the name, then user@host:port.
  expect(within(cardFor("Production API")).getByText("Production API", { selector: "strong" })).toBeTruthy();
  expect(within(cardFor("Production API")).getByText("deploy@api.example.com:2222")).toBeTruthy();
  expect(within(cardFor("Production API")).getByRole("button", { name: "Open terminal" })).toBeTruthy();
  expect(within(cardFor("Production API")).getByRole("button", { name: "Files (SFTP)" })).toBeTruthy();
  expect(screen.queryByText(/monitor|memory|uptime/i)).toBeNull();

  fireEvent.click(card);
  expect(screen.getByRole("complementary", { name: "Host details" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Connect" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Connection settings" })).toBeTruthy();
  expect(screen.getByText("Connection information")).toBeTruthy();
  expect(commands).toEqual(["ssh_hosts_load", "ssh_hosts_import_config"]);
});

test("online filter and Open terminal use existing connection state only", async () => {
  mockHosts();
  useUIStore.setState({ mainSurface: "ssh-hosts" });
  const session: Session = {
    id: "live-production",
    title: "Production API",
    dir: "/srv/api",
    branch: "main",
    runState: "idle",
    updatedAt: 1,
    ptyId: 71,
    transportGeneration: "tg-production",
    remote: { host: "api.example.com", port: 2222, user: "deploy", authMethod: "agent" },
    connection: { transport: "ssh", phase: "ready", source: "backend", updatedAt: 1 },
  };
  useSessionsStore.setState({ sessions: [session], activeSessionId: session.id });
  render(<SshHostsDashboard sessions={[session]} />);

  await screen.findByRole("button", { name: "View Production API host details" });
  fireEvent.click(screen.getByRole("button", { name: "Online" }));
  expect(screen.getByRole("button", { name: "View Production API host details" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "View Production API host details" }));
  fireEvent.click(detail().getByRole("button", { name: "Open terminal" }));
  expect(useUIStore.getState().mainSurface).toBe("terminal");
  expect(useSessionsStore.getState().activeSessionId).toBe(session.id);
});

test.each(["connecting", "needsUserAction", "failed", "disconnected", "exited"] as const)("%s SSH terminal is reused unless a new connection is requested", async (phase) => {
  mockHosts();
  const session: Session = {
    id: "original", title: "Deploy", dir: "~", branch: "", runState: "idle", updatedAt: 1,
    remote: { host: savedHost.host, user: savedHost.user, port: savedHost.port, authMethod: "agent" },
    connection: { transport: "ssh", phase, source: "backend", updatedAt: 1 },
  };
  useSessionsStore.setState({ sessions: [session], activeSessionId: "" });
  useUIStore.setState({ mainSurface: "ssh-hosts" });
  render(<SshHostsDashboard sessions={[session]} />);
  const card = await screen.findByRole("button", { name: "View Production API host details" });
  if (phase === "needsUserAction") expect(within(cardFor("Production API")).getByText("Needs your action")).toBeTruthy();
  fireEvent.click(card);
  fireEvent.click(detail().getByRole("button", { name: "Open terminal" }));
  expect(useSessionsStore.getState().activeSessionId).toBe(session.id);
  expect(useSessionsStore.getState().sessions).toHaveLength(1);
  expect(useUIStore.getState().mainSurface).toBe("terminal");
  useUIStore.setState({ mainSurface: "ssh-hosts" });
  fireEvent.click(screen.getByRole("button", { name: "New SSH connection" }));
  expect(useSessionsStore.getState().sessions).toHaveLength(2);
  expect(useSessionsStore.getState().activeSessionId).not.toBe(session.id);
});

test("hosts on one endpoint behind different bastions do not share a live terminal", async () => {
  const bastion = (id: string, host: string) => ({ id, label: id, host, port: 22, user: "deploy", auth_method: "agent", identity_file: "" });
  const database = (id: string, label: string, jump: string) => ({ ...bastion(id, "10.0.0.5"), label, proxy_jump_profile_id: jump });
  mockIPC((command) => {
    if (command === "ssh_hosts_load") {
      return [bastion("jump-eu", "eu.example.test"), bastion("jump-us", "us.example.test"), database("db-eu", "EU database", "jump-eu"), database("db-us", "US database", "jump-us")];
    }
    if (command === "ssh_hosts_import_config") return { imported: [], skipped: 0, diagnostics: [] };
    throw new Error(`unexpected command: ${command}`);
  });
  const euSession: Session = {
    id: "live-eu",
    title: "EU database",
    dir: "/srv/eu",
    branch: "",
    runState: "idle",
    updatedAt: 1,
    ptyId: 72,
    transportGeneration: "tg-eu",
    remote: {
      host: "10.0.0.5",
      port: 22,
      user: "deploy",
      authMethod: "agent",
      route: { profileId: "jump-eu", jump: { host: "eu.example.test", port: 22, user: "deploy", authMethod: "agent" } },
    },
    connection: { transport: "ssh", phase: "ready", source: "backend", updatedAt: 1 },
  };
  useSessionsStore.setState({ sessions: [euSession], activeSessionId: "" });
  useUIStore.setState({ mainSurface: "ssh-hosts", overlay: null });
  render(<SshHostsDashboard sessions={[euSession]} />);

  const usCard = await screen.findByRole("button", { name: "View US database host details" });
  expect(within(cardFor("US database")).getByText("Offline")).toBeTruthy();
  expect(within(cardFor("EU database")).getByText("Online")).toBeTruthy();

  fireEvent.click(usCard);
  fireEvent.click(detail().getByRole("button", { name: "Connect" }));
  const usSession = useSessionsStore.getState().sessions.find((s) => s.id !== "live-eu");
  expect(usSession?.remote?.route?.profileId).toBe("jump-us");
  expect(useSessionsStore.getState().activeSessionId).toBe(usSession?.id);
  expect(useUIStore.getState().mainSurface).toBe("terminal");

  useUIStore.setState({ mainSurface: "ssh-hosts", overlay: null });
  // The card's own button reuses the live terminal without opening details first.
  fireEvent.click(within(cardFor("EU database")).getByRole("button", { name: "Open terminal" }));
  expect(useUIStore.getState().mainSurface).toBe("terminal");
  expect(useSessionsStore.getState().activeSessionId).toBe("live-eu");

  // Files (SFTP) opens the same terminal and shows its Files panel.
  useUIStore.setState({ mainSurface: "ssh-hosts", panelVisible: false, inspectorTab: "changes" });
  fireEvent.click(within(cardFor("EU database")).getByRole("button", { name: "Files (SFTP)" }));
  expect(useSessionsStore.getState().activeSessionId).toBe("live-eu");
  expect(useUIStore.getState().panelVisible).toBe(true);
  expect(useUIStore.getState().inspectorTab).toBe("files");
});
