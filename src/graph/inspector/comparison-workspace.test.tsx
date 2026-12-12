import { Effect } from "effect";
import type { ReactElement, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeGraph } from "../model";
import { representativeQuery } from "../model/fixture";
import { initialPositions } from "../view/scene";
import { WorkspaceScene } from "../view/workspace-scene";
import { ComparisonPanel } from "./comparison-panel";
import {
  type ComparisonView,
  comparisonHighlights,
  type WorkspaceComparison,
} from "./comparison-workspace";
import { GraphWorkspace } from "./workspace";

// Execute real component handlers with deterministic hook cells. This is not a
// DOM renderer: browser event dispatch, layout and focus remain separate gates.
const hooks = vi.hoisted(() => ({
  cells: [] as unknown[],
  index: 0,
  context: null as unknown,
  effects: [] as (() => unknown)[],
}));
vi.mock("@/components/ui/button", () => ({ Button: "button" }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const i = hooks.index++;
    if (!(i in hooks.cells))
      hooks.cells[i] = typeof initial === "function" ? initial() : initial;
    return [
      hooks.cells[i],
      (next: unknown) => {
        hooks.cells[i] =
          typeof next === "function" ? next(hooks.cells[i]) : next;
      },
    ];
  },
  useRef: (value: unknown) => {
    const i = hooks.index++;
    if (!(i in hooks.cells)) hooks.cells[i] = { current: value };
    return hooks.cells[i];
  },
  useMemo: (read: () => unknown) => read(),
  useCallback: (callback: unknown) => callback,
  useContext: () => hooks.context,
  useId: () => "test-id",
  useLayoutEffect: () => {},
  useEffect: (effect: () => unknown) => {
    hooks.effects.push(effect);
  },
}));

type Element = ReactElement<Record<string, unknown>>;
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const element = node as Element;
  return [element, ...elements(element.props.children as ReactNode)];
}
function button(tree: ReactNode, label: string, index = 0) {
  const matches = elements(tree).filter(
    (element) => element.props.children === label,
  );
  const target = matches[index];
  expect(target, label).toBeDefined();
  return target.props.onClick as () => void;
}
function render<T>(component: () => T) {
  hooks.index = 0;
  hooks.effects = [];
  return component();
}
const sample = Effect.runSync(decodeGraph(representativeQuery));
class FocusTarget {
  isConnected = true;
  focus = vi.fn();
}
afterEach(() => {
  hooks.cells = [];
  hooks.context = null;
  vi.unstubAllGlobals();
});

describe("loaded workspace comparison wiring", () => {
  it("picks Grace as B then Ada as A from real result actions, swaps, selects exact evidence and clears", () => {
    const origin = new FocusTarget();
    vi.stubGlobal("HTMLElement", FocusTarget);
    vi.stubGlobal("document", { activeElement: origin });
    const select = vi.fn();
    const props = {
      graph: sample,
      selection: { kind: "relationship" as const, id: "loop" },
      onSelectionChange: select,
    };
    const workspace = () => render(() => GraphWorkspace(props));
    let tree = workspace();
    const adapter = { capture: vi.fn(), restore: vi.fn() };
    (tree.props.value as WorkspaceComparison).registerView(adapter);
    button(tree, "Use as B", 1)();
    tree = workspace();
    button(tree, "Use as A", 0)();
    tree = workspace();
    const panel = () => {
      const result = elements(tree).find(
        (element) => element.type === ComparisonPanel,
      );
      if (!result)
        throw Error("ComparisonPanel missing from production workspace");
      return result;
    };
    let panelProps = panel().props as unknown as Parameters<
      typeof ComparisonPanel
    >[0];
    expect(panelProps.state).toMatchObject({ aId: "001", bId: "1" });
    expect(adapter.capture).toHaveBeenCalledTimes(1);
    panelProps.onChange(
      { ...panelProps.state, relationshipTypes: ["KNOWS"] },
      {
        type: "options",
        options: { direction: "outgoing", relationshipTypes: ["KNOWS"] },
      },
    );
    tree = workspace();
    let context = tree.props.value as WorkspaceComparison;
    expect(context.evidence?.status).toBe("complete");
    if (context.evidence?.status !== "complete")
      throw Error("missing evidence");
    expect(context.evidence.value.neighbors).toMatchObject({
      aCount: 1,
      bCount: 0,
      aRelationshipCount: 2,
      bRelationshipCount: 0,
      common: [],
    });
    expect([
      ...comparisonHighlights(context.evidence).relationships.keys(),
    ]).toEqual(["001", "parallel"]);
    panelProps = panel().props as unknown as Parameters<
      typeof ComparisonPanel
    >[0];
    const panelTree = ComparisonPanel(panelProps);
    const evidenceButton = elements(panelTree).find(
      (element) => element.props.children === '"parallel"',
    );
    if (!evidenceButton) throw Error("parallel evidence missing");
    (evidenceButton.props.onClick as () => void)();
    expect(select).toHaveBeenLastCalledWith({
      kind: "relationship",
      id: "parallel",
    });
    button(panelTree, "Swap A and B")();
    tree = workspace();
    context = tree.props.value as WorkspaceComparison;
    if (context.evidence?.status !== "complete")
      throw Error("missing swapped evidence");
    expect(context.evidence.value.neighbors).toMatchObject({
      aCount: 0,
      bCount: 1,
      bRelationshipCount: 2,
    });
    panelProps = panel().props as unknown as Parameters<
      typeof ComparisonPanel
    >[0];
    button(ComparisonPanel(panelProps), "Clear comparison")();
    tree = workspace();
    expect((tree.props.value as WorkspaceComparison).evidence).toBeNull();
    expect(adapter.restore).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenLastCalledWith(props.selection);
    expect(origin.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("graph controls share exact A/B picks and restore the captured camera after zoom", () => {
    const pick = vi.fn();
    let adapter: ComparisonView | undefined;
    hooks.context = {
      pick,
      evidence: null,
      registerView: (view: ComparisonView) => {
        adapter = view;
        return () => {};
      },
    };
    const props = {
      graph: sample,
      selection: { kind: "node" as const, id: "001" },
      onSelectionChange: vi.fn(),
      theme: "light",
    };
    const scene = () => render(() => WorkspaceScene(props));
    let tree = scene();
    hooks.effects[0]();
    adapter?.capture();
    const canvas = elements(tree).find((element) => element.type === "canvas");
    if (!canvas) throw Error("graph canvas missing");
    const ada = initialPositions(sample).find((node) => node.id === "001");
    if (!ada) throw Error("Ada missing");
    const focus = vi.fn();
    (canvas.props.onPointerDown as (event: unknown) => void)({
      button: 0,
      clientX: ada.x + 270,
      clientY: ada.y + 260,
      pointerId: 1,
      currentTarget: { setPointerCapture: vi.fn(), focus },
    });
    expect(props.onSelectionChange).toHaveBeenLastCalledWith({
      kind: "node",
      id: "001",
    });
    expect(focus).toHaveBeenCalledOnce();
    button(tree, "Use selected graph node as A")();
    expect(pick).toHaveBeenLastCalledWith("a", "001");
    props.selection.id = "1";
    tree = scene();
    button(tree, "Use selected graph node as B")();
    expect(pick).toHaveBeenLastCalledWith("b", "1");
    const zoom = elements(tree).find(
      (element) => element.props["aria-label"] === "Zoom in",
    );
    if (!zoom) throw Error("zoom control missing");
    (zoom.props.onClick as () => void)();
    tree = scene();
    expect(
      elements(tree).some(
        (element) =>
          Array.isArray(element.props.children) &&
          element.props.children[0] === 125,
      ),
    ).toBe(true);
    adapter?.restore();
    tree = scene();
    expect(
      elements(tree).some(
        (element) =>
          Array.isArray(element.props.children) &&
          element.props.children[0] === 100,
      ),
    ).toBe(true);
  });

  it("keeps loaded comparison evidence and identities when the display hides Ada", () => {
    vi.stubGlobal("HTMLElement", FocusTarget);
    vi.stubGlobal("document", { activeElement: new FocusTarget() });
    const tree = render(() =>
      GraphWorkspace({
        graph: {
          nodes: sample.nodes.filter((node) => node.id === "1"),
          relationships: [],
        },
        loadedGraph: sample,
        selection: { kind: "node", id: "001" },
        onSelectionChange: vi.fn(),
      }),
    );
    const context = tree.props.value as WorkspaceComparison;
    context.pick("b", "1");
    context.pick("a", "001");
    const next = render(() =>
      GraphWorkspace({
        graph: {
          nodes: sample.nodes.filter((node) => node.id === "1"),
          relationships: [],
        },
        loadedGraph: sample,
        selection: { kind: "node", id: "001" },
        onSelectionChange: vi.fn(),
      }),
    );
    const panel = elements(next).find(
      (element) => element.type === ComparisonPanel,
    );
    if (!panel) throw Error("comparison missing");
    const props = panel.props as unknown as Parameters<
      typeof ComparisonPanel
    >[0];
    expect(props.graph).toBe(sample);
    expect(props.state).toMatchObject({ aId: "001", bId: "1" });
    expect(props.visibleNodeIds?.has("001")).toBe(false);
    expect((next.props.value as WorkspaceComparison).evidence).toMatchObject({
      status: "complete",
    });
  });
});
