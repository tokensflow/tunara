import assert from "node:assert/strict";
import test from "node:test";

import {
  foregroundSshTarget,
  groupSessionsForSidebar,
  knownRemoteCwd,
  liveSessionsOnEndpoint,
  representativeSession,
  sessionMatchesSidebarSearch,
  sidebarActivityLabel,
  sidebarCwdLabel,
  sidebarGroupKey,
  sidebarGroupKeyFromEndpoint,
  sshCardConnectionPhase,
  sshConnectionPhaseTone,
  sshEndpointLabel,
  titlebarDeviceCaption,
  titlebarTerminalActivity,
} from "../src/modules/session/sidebar-groups.ts";
import { autoSessionTitle, autoTitleCollides, sessionDisplayTitle } from "../src/modules/session/default-title.ts";

function local(id, dir, patch = {}) {
  return { id, title: id, dir, branch: "", runState: "idle", updatedAt: 1, ...patch };
}

function remote(id, dir, endpoint, patch = {}) {
  return local(id, dir, { remote: { port: 22, ...endpoint }, ...patch });
}

test("sidebarGroupKey isolates local and SSH sessions that share a path string", () => {
  assert.equal(sidebarGroupKey(local("a", "/tmp")), "local:/tmp");
  assert.equal(
    sidebarGroupKey(remote("b", "/tmp", { user: "deploy", host: "box" })),
    "ssh:deploy@box:22",
  );
});

test("sidebarGroupKey keeps one SSH host together across OSC 7 cwd changes", () => {
  const before = remote("s", "deploy@box", { user: "deploy", host: "box" });
  const after = remote("s", "/var/www", { user: "deploy", host: "box" });
  assert.equal(sidebarGroupKey(before), sidebarGroupKey(after));
});

test("sidebarGroupKey treats host case as the same machine and keeps ports distinct", () => {
  assert.equal(
    sidebarGroupKey(remote("a", "/root", { user: "root", host: "Prod.Example" })),
    sidebarGroupKeyFromEndpoint({ user: "root", host: "prod.example", port: 22 }),
  );
  assert.notEqual(
    sidebarGroupKey(remote("a", "/root", { user: "root", host: "box", port: 22 })),
    sidebarGroupKey(remote("b", "/root", { user: "root", host: "box", port: 2222 })),
  );
});

test("groupSessionsForSidebar does not merge two hosts that share /root", () => {
  const groups = groupSessionsForSidebar([
    remote("a", "/root", { user: "root", host: "one" }),
    remote("b", "/root", { user: "root", host: "two" }),
    local("c", "/root"),
  ]);
  assert.deepEqual(groups.map((group) => group.key), [
    "ssh:root@one:22",
    "ssh:root@two:22",
    "local:/root",
  ]);
  assert.deepEqual(groups.map((group) => group.kind), ["ssh", "ssh", "local"]);
});

test("groupSessionsForSidebar preserves insertion order and prototype-like local dirs", () => {
  const groups = groupSessionsForSidebar([
    local("proto", "__proto__"),
    local("ctor", "constructor"),
    local("again", "__proto__"),
  ]);
  assert.deepEqual(groups.map((group) => group.key), ["local:__proto__", "local:constructor"]);
  assert.deepEqual(groups[0].sessions.map((session) => session.id), ["proto", "again"]);
});

test("groupSessionsForSidebar returns no groups for an empty list", () => {
  assert.deepEqual(groupSessionsForSidebar([]), []);
});

test("sessionMatchesSidebarSearch finds SSH hosts after cwd becomes a path", () => {
  const session = remote("s", "/var/www", { user: "alice", host: "prod.internal", port: 2222 });
  assert.equal(sessionMatchesSidebarSearch(session, "prod"), true);
  assert.equal(sessionMatchesSidebarSearch(session, "alice@prod.internal:2222"), true);
  assert.equal(sessionMatchesSidebarSearch(session, "www"), true);
  assert.equal(sessionMatchesSidebarSearch(session, "nope"), false);
});

test("sidebarCwdLabel uses basename for remote POSIX cwd and keeps user@host before OSC 7", () => {
  assert.equal(sidebarCwdLabel(local("a", "/Users/me/project")), "project");
  assert.equal(sidebarCwdLabel(remote("b", "deploy@box", { user: "deploy", host: "box" })), "deploy@box");
  assert.equal(sidebarCwdLabel(remote("c", "/var/www", { user: "deploy", host: "box" })), "www");
  assert.equal(knownRemoteCwd("deploy@box"), null);
  assert.equal(knownRemoteCwd("/var/www"), "/var/www");
});

test("sshEndpointLabel omits port 22", () => {
  assert.equal(sshEndpointLabel({ user: "a", host: "h", port: 22 }), "a@h");
  assert.equal(sshEndpointLabel({ user: "a", host: "h", port: 2222 }), "a@h:2222");
});

test("representativeSession prefers the active session then the latest update", () => {
  const sessions = [
    local("old", "/tmp", { updatedAt: 1 }),
    local("new", "/tmp", { updatedAt: 9 }),
  ];
  assert.equal(representativeSession(sessions, "old")?.id, "old");
  assert.equal(representativeSession(sessions, "missing")?.id, "new");
});

test("liveSessionsOnEndpoint matches the sidebar host key, not cwd", () => {
  const sessions = [
    remote("a", "/tmp", { user: "deploy", host: "box" }),
    remote("b", "/var/www", { user: "deploy", host: "box" }),
    remote("c", "/tmp", { user: "deploy", host: "other" }),
    local("d", "/tmp"),
  ];
  assert.deepEqual(
    liveSessionsOnEndpoint(sessions, { user: "deploy", host: "box", port: 22 }).map((session) => session.id),
    ["a", "b"],
  );
});

test("sshCardConnectionPhase stays quiet while ready and never invents local phases", () => {
  assert.equal(sshCardConnectionPhase(local("a", "/tmp")), null);
  assert.equal(
    sshCardConnectionPhase(remote("b", "/tmp", { user: "a", host: "h" }, {
      connection: { transport: "ssh", phase: "ready", source: "backend", updatedAt: 1 },
    })),
    null,
  );
  assert.equal(
    sshCardConnectionPhase(remote("c", "/tmp", { user: "a", host: "h" }, {
      connection: { transport: "ssh", phase: "connecting", source: "backend", updatedAt: 1 },
    })),
    "connecting",
  );
  assert.equal(sshConnectionPhaseTone("connecting"), "progress");
  assert.equal(sshConnectionPhaseTone("needsUserAction"), "warning");
  assert.equal(sshConnectionPhaseTone("disconnected"), "error");
});

test("sidebarActivityLabel names the running program only", () => {
  assert.equal(sidebarActivityLabel(local("a", "/p", { runState: "running", lastCommand: "FOO=1 sudo /usr/bin/vim /etc/hosts" })), "vim");
  assert.equal(sidebarActivityLabel(local("b", "/p", { runState: "idle", lastCommand: "vim" })), "");
  assert.equal(sidebarActivityLabel(local("c", "/p", { runState: "running", agent: "CC", lastCommand: "claude" })), "");
  assert.equal(sidebarActivityLabel(local("d", "/p", { runState: "running", lastCommand: "cd ~/repo && lazygit" })), "lazygit");
});

test("automatic terminal titles name the place and what runs there", () => {
  const shell = { loginShell: "zsh" };
  const unnamed = { title: "", defaultTitleIndex: 1 };
  assert.equal(autoSessionTitle(local("a", "/Users/me/code", unnamed), shell), "code · zsh");
  assert.equal(autoSessionTitle(local("b", "/Users/me/code", { ...unnamed, runState: "running", lastCommand: "cd api && FOO=1 vim main.go" }), shell), "code · vim");
  // A finished command no longer runs; the shell is back in the foreground.
  assert.equal(autoSessionTitle(local("c", "/Users/me/code", { ...unnamed, runState: "done", lastCommand: "vim" }), shell), "code · zsh");
  assert.equal(autoSessionTitle(local("d", "/Users/me/code", { ...unnamed, runState: "running", lastCommand: "herdr" }), { ...shell, focusedCwd: "/opt/task/commander" }), "commander · HerdR");
  assert.equal(autoSessionTitle(local("e", "/Users/me/code", { ...unnamed, runState: "running", lastCommand: "herdr --session ops" }), shell), "ops · HerdR");
  // The local shell is unknown on a remote host, and its cwd is unknown before OSC 7.
  assert.equal(autoSessionTitle(remote("f", "/root", { user: "root", host: "box" }, unnamed), shell), "root");
  assert.equal(autoSessionTitle(remote("g", "root@box", { user: "root", host: "box" }, unnamed), shell), "");
  assert.equal(sessionDisplayTitle(remote("g", "root@box", { user: "root", host: "box" }, { ...unnamed, defaultTitleIndex: 2 }), shell), "Terminal 2");
  assert.equal(sessionDisplayTitle(local("h", "/Users/me/code", { ...unnamed, customTitle: "Release" }), shell), "Release");
  // A real stored title from an older build is not replaced; a stored default name is.
  assert.equal(sessionDisplayTitle(local("i", "/Users/me/code", { title: "Deploy" }), shell), "Deploy");
  assert.equal(sessionDisplayTitle(local("j", "/Users/me/code", { title: "Terminal 3" }), shell), "code · zsh");
});

test("terminals that share an automatic title show their numbers", () => {
  const shell = { loginShell: "zsh" };
  const first = local("a", "/Users/me/code", { title: "", defaultTitleIndex: 1 });
  const second = local("b", "/Users/me/code", { title: "", defaultTitleIndex: 2 });
  const editor = local("c", "/Users/me/code", { title: "", defaultTitleIndex: 3, runState: "running", lastCommand: "vim" });
  const peers = [first, second, editor];
  assert.equal(autoTitleCollides(first, peers, shell), true);
  assert.equal(autoTitleCollides(editor, peers, shell), false);
  assert.equal(sessionDisplayTitle(second, { ...shell, numbered: autoTitleCollides(second, peers, shell) }), "code · zsh 2");
  assert.equal(sessionDisplayTitle(editor, { ...shell, numbered: autoTitleCollides(editor, peers, shell) }), "code · vim");
});

test("sshConnectionPhaseTone keeps not-started sessions neutral and ready sessions green", () => {
  assert.equal(sshConnectionPhaseTone("pending"), "neutral");
  assert.equal(sshConnectionPhaseTone("ready"), "success");
});

test("foregroundSshTarget names the host of an ssh still running in a local shell", () => {
  const running = (lastCommand, patch = {}) => local("s", "/tmp", { runState: "running", lastCommand, ...patch });
  assert.equal(foregroundSshTarget(running("ssh us-16gb")), "us-16gb");
  assert.equal(foregroundSshTarget(running("cd ~ && ssh -p 2222 -i ~/.ssh/k me@box -t htop")), "me@box");
  assert.equal(foregroundSshTarget(running("ssh -tA dmit")), "dmit");
  assert.equal(foregroundSshTarget(running("sudo /usr/bin/ssh -o ProxyJump=dmit -- host")), "host");
  assert.equal(foregroundSshTarget(running("ssh-keygen -t ed25519")), null);
  assert.equal(foregroundSshTarget(running("echo ssh us-16gb")), null);
  assert.equal(foregroundSshTarget(local("s", "/tmp", { runState: "idle", lastCommand: "ssh us-16gb" })), null);
  assert.equal(foregroundSshTarget(running("ssh us-16gb", { remote: { host: "x", port: 22, user: "u" } })), null);
});

test("the titlebar pill names an SSH host once instead of repeating its user", () => {
  // `root@10.178.14.5:16201 · /root | root · HerdR 2` showed `root` three times.
  const session = remote("a", "/root", { host: "10.178.14.5", port: 16201, user: "root" });
  const group = groupSessionsForSidebar([session])[0];
  assert.deepEqual(titlebarDeviceCaption(group), { label: "10.178.14.5:16201 · /root", detail: "root@10.178.14.5:16201 · /root" });
  assert.equal(titlebarDeviceCaption(group, "auto-a").label, "auto-a · /root");
  const named = groupSessionsForSidebar([remote("b", "/root", { host: "10.178.14.5", port: 16201, user: "root", hostLabel: "prod" })])[0];
  assert.equal(titlebarDeviceCaption(named, "auto-a").label, "prod · /root");

  assert.equal(titlebarTerminalActivity("root · HerdR 2", "/root"), "HerdR 2");
  assert.equal(titlebarTerminalActivity("root", "/root"), "");
  assert.equal(titlebarTerminalActivity("root 2", "/root"), "");
  assert.equal(titlebarTerminalActivity("rootfs · vim", "/root"), "rootfs · vim");
  assert.equal(titlebarTerminalActivity("api · vim", "/srv/web"), "api · vim");
  assert.equal(titlebarTerminalActivity("Deploy", "/root"), "Deploy");
});
