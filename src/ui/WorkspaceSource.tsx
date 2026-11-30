import type { Session } from "./types";
import { useT } from "@/modules/i18n";
import { currentWorkspaceWorktree } from "@/modules/git/workspace-context";
import { dedupeConsecutiveLabelParts } from "./lib/accessible-label";

export function WorkspaceSourceChip({ session }: { session: Session }) {
  const t = useT();
  const workspace = session.workspace;
  const worktree = currentWorkspaceWorktree(workspace);
  if (!workspace || !worktree) {
    if (session.workspaceState !== "unavailable") return null;
    return (
      <span title={t("workspace.unavailable_hint")} className="workspace-source-chip-span">
        <span aria-hidden="true">!</span>
        {t("workspace.unavailable")}
      </span>
    );
  }

  const branch = worktree.detached
    ? t("workspace.detached")
    : worktree.branch ?? t("workspace.unknown_branch");
  const title = dedupeConsecutiveLabelParts([
    workspace.repository.host ?? "",
    workspace.repository.name,
    worktree.path,
    branch,
  ]).join(" / ");

  return (
    <span
      title={title}
      className="workspace-source-chip-span-2"
    >
      <span
        aria-hidden="true"
        style={{
          width: 6,
          height: 6,
          borderRadius: "50%",
          background: !worktree.available
            ? "var(--c-error)"
            : worktree.dirtyFiles === undefined
              ? "var(--c-text-6)"
              : worktree.dirtyFiles > 0
                ? "var(--c-warning)"
                : "var(--c-success)",
          flexShrink: 0,
        }}
      />
      <span className="workspace-source-chip-span-3">
        {workspace.repository.name}/{worktree.name}
      </span>
    </span>
  );
}
