import type { RefObject } from "react";
import "./terminal-search-bar.css";
import { CloseIcon, SearchIcon } from "./shared";
import { CaretDown, CaretUp, Icon } from "@/ui/icons";
import { useT } from "@/modules/i18n";
import { formatShortcut } from "./formatShortcut";

interface TerminalSearchBarProps {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  count: { current: number; total: number } | null;
  useRegex: boolean;
  caseSensitive: boolean;
  onQueryChange: (value: string) => void;
  onNext: () => void;
  onPrev: () => void;
  onClose: () => void;
  onToggleRegex: () => void;
  onToggleCaseSensitive: () => void;
}

export function TerminalSearchBar({
  inputRef,
  query,
  count,
  useRegex,
  caseSensitive,
  onQueryChange,
  onNext,
  onPrev,
  onClose,
  onToggleRegex,
  onToggleCaseSensitive,
}: TerminalSearchBarProps) {
  const t = useT();
  const hasResults = count && count.total > 0;
  const noMatch = count && count.total === 0 && query.length > 0;
  const prevShortcut = formatShortcut("Shift+Enter");
  const nextShortcut = formatShortcut("Enter");
  const closeShortcut = formatShortcut("Escape");

  return (
    <div className="terminal-search-bar">
      <SearchIcon size={13} color={hasResults ? "var(--c-accent)" : noMatch ? "var(--c-error)" : "var(--c-text-5)"} />
      <input
        className="ui-native-control"
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          } else if (e.key === "Enter") {
            e.preventDefault();
            if (e.shiftKey) onPrev();
            else onNext();
          }
        }}
        aria-label={t("term.search.placeholder")}
        placeholder={t("term.search.placeholder")}
      />

      <div className="terminal-search-divider" />

      <button
        type="button"
        onClick={onToggleRegex}
        title={t("term.search.regex")}
        aria-label={t("term.search.regex")}
        aria-pressed={useRegex}
        className="hover-bg"
      >
        .*
      </button>
      <button
        type="button"
        onClick={onToggleCaseSensitive}
        title={t("term.search.case_sensitive")}
        aria-label={t("term.search.case_sensitive")}
        aria-pressed={caseSensitive}
        className="hover-bg"
      >
        Aa
      </button>

      <span
        aria-live="polite"
        aria-atomic="true"
        aria-hidden={!count}
        className="terminal-search-position"
        data-no-match={Boolean(noMatch)}
      >
        {!count || count.total === 0 ? "0" : `${count.current}/${count.total}`}
      </span>

      <div className="terminal-search-divider" />

      <button type="button" onClick={onPrev} title={`${t("term.search.prev")} ${prevShortcut}`} aria-label={`${t("term.search.prev")} ${prevShortcut}`} className="hover-bg" disabled={!hasResults}>
        <Icon icon={CaretUp} size={12} weight="bold" />
      </button>
      <button type="button" onClick={onNext} title={`${t("term.search.next")} ${nextShortcut}`} aria-label={`${t("term.search.next")} ${nextShortcut}`} className="hover-bg" disabled={!hasResults}>
        <Icon icon={CaretDown} size={12} weight="bold" />
      </button>
      <button type="button" onClick={onClose} title={`${t("common.close")} ${closeShortcut}`} aria-label={`${t("common.close")} ${closeShortcut}`} className="hover-bg">
        <CloseIcon size={12} strokeWidth={2.2} />
      </button>
    </div>
  );
}
