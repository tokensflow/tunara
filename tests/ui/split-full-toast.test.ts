import { beforeEach, expect, test } from "vitest";
import { t } from "@/modules/i18n/core.ts";
import { useSessionsStore } from "@/state/sessions";
import { useUIStore } from "@/state/ui";
import type { Session } from "@/ui/types";

function session(id: string): Session {
  return { id, title: id, dir: "/work", branch: "main", runState: "idle", updatedAt: 1 };
}

const pane = (sessionId: string) => ({ type: "pane" as const, sessionId });

beforeEach(() => {
  useSessionsStore.setState({ sessions: ["a", "b", "c", "d"].map(session), activeSessionId: "a" });
  useUIStore.setState({
    toasts: [],
    split: { root: {
      type: "split", direction: "horizontal", ratio: 0.5,
      first: { type: "split", direction: "vertical", ratio: 0.5, first: pane("a"), second: pane("b") },
      second: { type: "split", direction: "vertical", ratio: 0.5, first: pane("c"), second: pane("d") },
    } },
  });
});

test("a fifth split is refused with a visible warning instead of silently", () => {
  useSessionsStore.getState().splitWithNewSession("horizontal");

  expect(useSessionsStore.getState().sessions).toHaveLength(4);
  const toasts = useUIStore.getState().toasts;
  const toast = toasts[toasts.length - 1];
  expect(toast).toMatchObject({ sessionId: "a", title: t("reader.split_full"), variant: "warning" });
});
