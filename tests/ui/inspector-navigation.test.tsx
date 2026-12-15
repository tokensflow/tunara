import { describe, expect, test } from "vitest";
import { fitInspectorTabs, resolveInspectorNavigation } from "@/ui/inspector-navigation";

describe("inspector navigation", () => {
  test("keeps Files and Changes primary and puts unavailable tools in overflow", () => {
    expect(resolveInspectorNavigation({
      filesOnly: false,
      isRemote: false,
    })).toEqual({
      all: ["files", "changes", "preview"],
      primary: ["files", "changes"],
      secondary: ["preview"],
    });
  });

  test("promotes SSH tools (Transfers and Forwarding) to primary tabs on remote sessions", () => {
    expect(resolveInspectorNavigation({
      filesOnly: false,
      isRemote: true,
      previewAvailable: true,
      hasInProgressTransfer: true,
    }).primary).toEqual([
      "files",
      "preview",
      "transfers",
      "forwarding",
    ]);
    expect(resolveInspectorNavigation({ filesOnly: false, isRemote: true, current: "forwarding" })).toEqual({
      all: ["files", "changes", "preview", "transfers", "forwarding"],
      primary: ["files", "transfers", "forwarding"],
      secondary: ["changes", "preview"],
    });
  });

  test("preserves a dedicated files-only projection for callers that request it", () => {
    expect(resolveInspectorNavigation({
      filesOnly: true,
      isRemote: true,
    })).toEqual({ all: ["files"], primary: ["files"], secondary: [] });
  });

  test("fits tabs on one row and keeps an overflowing active tab visible", () => {
    const tabs = ["files", "preview", "transfers", "forwarding"];
    const widths = [40, 40, 40, 70];
    // 40+4+40+4+40 = 128 fits; forwarding (70) does not.
    expect(fitInspectorTabs(tabs, widths, 140, "files", 4)).toEqual({
      visible: ["files", "preview", "transfers"],
      overflow: ["forwarding"],
    });
    // The active wide tab evicts tabs from the end until it fits, never files.
    expect(fitInspectorTabs(tabs, widths, 140, "forwarding", 4)).toEqual({
      visible: ["files", "forwarding"],
      overflow: ["preview", "transfers"],
    });
    expect(fitInspectorTabs(tabs, widths, 400, "files", 4).overflow).toEqual([]);
  });
});
