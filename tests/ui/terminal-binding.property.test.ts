import fc from "fast-check";
import { expect, test } from "vitest";
import {
  advanceTerminalFocusEpoch,
  issueFocusReturnToken,
  registerTerminalBinding,
  resetTerminalBindingsForTests,
  returnTerminalFocus,
  setLogicalActiveTerminalPane,
  type TerminalFocusReturnToken,
} from "@/modules/terminal/lib/binding-aware-async-action";

type Pane = "left" | "right";
type Identity = Omit<TerminalFocusReturnToken, "focusEpoch">;
type Change = Exclude<keyof Identity, "paneId">;

interface Model {
  active: Pane | null;
  intent: number;
  revisions: Partial<Record<Pane, number>>;
  captured: { pane: Pane; revision?: number; intent: number }[];
}

interface Real {
  identities: Record<Pane, Identity>;
  captured: (TerminalFocusReturnToken | null)[];
  focused: number[];
}

const pane = fc.constantFrom<Pane>("left", "right");
const change = fc.constantFrom<Change>(
  "logicalSessionId", "physicalPtyId", "transportGeneration", "terminalInstanceEpoch",
);

const switchPane = (next: Pane): fc.Command<Model, Real> => ({
  check: () => true,
  run(model) {
    if (model.active !== next) model.intent++;
    model.active = next;
    setLogicalActiveTerminalPane(next);
  },
  toString: () => "switchPane(" + next + ")",
});

const moveFocus: fc.Command<Model, Real> = {
  check: () => true,
  run(model) {
    model.intent++;
    advanceTerminalFocusEpoch();
  },
  toString: () => "moveFocus()",
};

const rebind = (target: Pane, field: Change): fc.Command<Model, Real> => ({
  check: () => true,
  run(model, real) {
    const revision = (model.revisions[target] ?? 0) + 1;
    model.revisions[target] = revision;
    const value = field === "physicalPtyId" || field === "terminalInstanceEpoch" ? revision : field + "-" + revision;
    const identity = { ...real.identities[target], [field]: value };
    real.identities[target] = identity;
    registerTerminalBinding(identity, () => real.focused.push(revision));
  },
  toString: () => "rebind(" + target + ", " + field + ")",
});

const capture = (target: Pane): fc.Command<Model, Real> => ({
  check: () => true,
  run(model, real) {
    model.captured.push({ pane: target, revision: model.revisions[target], intent: model.intent });
    const token = issueFocusReturnToken(target);
    expect(token !== null).toBe(model.revisions[target] !== undefined);
    real.captured.push(token);
  },
  toString: () => "capture(" + target + ")",
});

const deliver = (index: number): fc.Command<Model, Real> => ({
  check: (model) => model.captured.length > 0,
  run(model, real) {
    const slot = index % model.captured.length;
    const { pane, revision, intent } = model.captured[slot];
    const token = real.captured[slot];
    const allowed = revision !== undefined && model.revisions[pane] === revision
      && model.active === pane && model.intent === intent;
    real.focused.length = 0;
    expect(token !== null && returnTerminalFocus(token)).toBe(allowed);
    expect(real.focused).toEqual(allowed ? [revision] : []);
  },
  toString: () => "deliver(" + index + ")",
});

test("only a continuation from the current session, transport and focus intent may take focus", () => {
  const commands = fc.commands([
    pane.map(switchPane),
    fc.constant(moveFocus),
    fc.tuple(pane, change).map(([target, field]) => rebind(target, field)),
    pane.map(capture),
    fc.nat(15).map(deliver),
  ], { maxCommands: 50, size: "large" });

  fc.assert(fc.property(commands, (trace) => {
    resetTerminalBindingsForTests();
    const identity = (paneId: Pane): Identity => ({
      paneId,
      logicalSessionId: "session-" + paneId,
      physicalPtyId: 0,
      transportGeneration: "initial",
      terminalInstanceEpoch: 0,
    });
    const model: Model = { active: null, intent: 0, revisions: {}, captured: [] };
    const real: Real = { identities: { left: identity("left"), right: identity("right") }, captured: [], focused: [] };
    try {
      fc.modelRun(() => ({ model, real }), [
        rebind("left", "transportGeneration"), switchPane("left"), capture("left"), deliver(0),
        rebind("left", "transportGeneration"), deliver(0),
        ...trace,
      ]);
    } finally {
      resetTerminalBindingsForTests();
    }
  }), { seed: 0xa277, numRuns: 200 });
});
