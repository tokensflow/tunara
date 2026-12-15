import { useT } from "@/modules/i18n";
import { useUIStore } from "@/state/ui";
import { useState } from "react";
import { ContextMenu, type MenuEntry } from "./ContextMenu";
import { Tooltip } from "./Tooltip";
import { CaretDown, Icon, MagnifyingGlass, Plus } from "@/ui/icons";

interface SidebarNewTerminalControlProps {
  onNewTerminal: () => void;
  onNewTerminalInDirectory?: () => void;
  searchOpen?: boolean;
  onToggleSearch?: () => void;
}

export function SidebarNewTerminalControl({
  onNewTerminal,
  onNewTerminalInDirectory,
  searchOpen = false,
  onToggleSearch,
}: SidebarNewTerminalControlProps) {
  const t = useT();
  const [menu, setMenu] = useState<{ items: MenuEntry[]; position: { x: number; y: number } } | null>(null);

  const openNewMenu = (event: React.MouseEvent<HTMLButtonElement>) => {
    // Drop the menu from the whole split button, right edges aligned, so it stays inside the sidebar.
    const group = event.currentTarget.closest(".sidebar-new-terminal > div") ?? event.currentTarget;
    const rect = group.getBoundingClientRect();
    setMenu({
      position: { x: rect.right, y: rect.bottom + 4 },
      items: [
        ...(onNewTerminalInDirectory
          ? [{ id: "new-terminal-directory", label: t("titlebar.new_terminal_in_directory"), icon: "folder" as const, action: onNewTerminalInDirectory }]
          : []),
        null,
        { id: "new-ssh-session", label: t("titlebar.new_ssh_session"), icon: "ssh", action: () => useUIStore.getState().openSshConnect() },
      ],
    });
  };

  return (
    <>
      <div className="sidebar-new-terminal">
        <h2>{t("sidebar.title")}</h2>
        <div>
          <Tooltip label={t("common.new_terminal")} style={{ flex: 1, minWidth: 0 }}>
          <button
            type="button"
            onClick={onNewTerminal}
            aria-label={t("common.new_terminal")}
          >
            <Icon icon={Plus} size={12} weight="bold" />
          </button>
          </Tooltip>
          <Tooltip label={t("sidebar.new_menu")}>
          <button
            type="button"
            onClick={openNewMenu}
            aria-label={t("sidebar.new_menu")}
            aria-haspopup="menu"
            aria-expanded={Boolean(menu)}
          >
            <Icon icon={CaretDown} size={10} weight="bold" />
          </button>
          </Tooltip>
        </div>
        {onToggleSearch && (
          <Tooltip label={t("sidebar.search.toggle")}>
            <button
              type="button"
              className="sidebar-search-toggle"
              onClick={onToggleSearch}
              aria-label={t("sidebar.search.toggle")}
              aria-pressed={searchOpen}
              aria-controls="sidebar-session-filter"
            >
              <Icon icon={MagnifyingGlass} size={13} />
            </button>
          </Tooltip>
        )}
      </div>
      {menu && <ContextMenu items={menu.items} position={menu.position} align="end" onClose={() => setMenu(null)} />}
    </>
  );
}
