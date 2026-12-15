import { Effect } from "effect";
import type { ReactElement, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EvidencePanel } from "../evidence/panel";
import { loadedEvidence } from "../evidence/state";
import { decodeGraph, type Graph } from "../model";
import { representativeQuery } from "../model/fixture";
import type { ProjectionFilter } from "../model/projection";
import { initialPositions } from "../view/scene";
import { WorkspaceScene } from "../view/workspace-scene";
import { ComparisonPanel } from "./comparison-panel";
import {
  type ComparisonView,
  comparisonHighlights,
  type WorkspaceComparison,
} from "./comparison-workspace";
import { ExplorationPanel } from "./exploration-panel";
import { GraphWorkspace } from "./workspace";

// Execute real component handlers with deterministic hook cells. This is not a
// DOM renderer: browser event dispatch, layout and focus remain separate gates.
const hooks = vi.hoisted(() => ({
  cells: [] as unknown[],
  index: 0,
  context: null as unknown,
  graph: null as unknown,
  effects: [] as (() => unknown)[],
}));
vi.mock("@/components/ui/button", () => ({ Button: "button" }));
vi.mock("../evidence/context", () => ({
  useEvidenceGraph: () => hooks.graph,
  EvidenceGraphContext: "evidence-provider",
}));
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
  useMemo: (read: () => unknown, deps: unknown[]) => {
    const i = hooks.index++;
    const saved = hooks.cells[i] as
      | { deps: unknown[]; value: unknown }
      | undefined;
    if (!saved || deps.some((dep, index) => !Object.is(dep, saved.deps[index])))
      hooks.cells[i] = { deps, value: read() };
    return (hooks.cells[i] as { value: unknown }).value;
  },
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
  hooks.graph = null;
  vi.unstubAllGlobals();
});

describe("loaded workspace comparison wiring", () => {
  it("retains exploration scope identity through exact selection and replaces it on local filtering", () => {
    let selection: Parameters<typeof GraphWorkspace>[0]["selection"] = null;
    const workspace = () =>
      render(() =>
        GraphWorkspace({
          graph: sample,
          selection,
          onSelectionChange: (next) => {
            selection = next;
          },
        }),
      );
    const exploration = (tree: ReactNode) => {
      const panel = elements(tree).find(
        (element) => element.type === ExplorationPanel,
      );
      if (!panel) throw Error("Missing exploration");
      return panel.props.graph;
    };
    let tree = workspace();
    const original = exploration(tree);
    selection = { kind: "relationship", id: "parallel" };
    tree = workspace();
    expect(exploration(tree)).toBe(original);
    const evidence = elements(tree).find(
      (element) => element.type === EvidencePanel,
    );
    if (!evidence) throw Error("Missing evidence controls");
    (evidence.props.onFilterChange as (value: ProjectionFilter) => void)({
      relationshipType: "SELF",
    });
    tree = workspace();
    expect(exploration(tree)).not.toBe(original);
    expect(selection).toEqual({ kind: "relationship", id: "parallel" });
  });
  it("keeps scene pins, positions and zoom while evidence membership hides and restores nodes", () => {
    const onSelectionChange = vi.fn();
    const scene = () =>
      render(() =>
        WorkspaceScene({
          graph: sample,
          selection: { kind: "node", id: "001" },
          onSelectionChange,
          theme: "light",
        }),
      );
    const canvas = (tree: ReactNode) => {
      const element = elements(tree).find(
        (element) => element.type === "canvas",
      );
      if (!element) throw Error("Missing canvas");
      return element.props;
    };
    let tree = scene();
    button(tree, "Pin node")();
    const zoom = elements(tree).find(
      (element) => element.props["aria-label"] === "Zoom in",
    );
    if (!zoom) throw Error("Missing zoom");
    (zoom.props.onClick as () => void)();
    tree = scene();
    const original = canvas(tree);
    const positions = JSON.parse(original["data-positions"] as string) as {
      id: string;
      pinned: boolean;
    }[];
    expect(positions.find((node) => node.id === "001")?.pinned).toBe(true);
    const hidden = loadedEvidence(sample, "partial", { sourceId: "missing" });
    hooks.graph = { nodes: hidden.nodes, relationships: hidden.relationships };
    tree = scene();
    expect(canvas(tree)["data-positions"]).toBe("[]");
    expect(canvas(tree)["data-camera"]).toBe(original["data-camera"]);
    hooks.graph = sample;
    tree = scene();
    expect(canvas(tree)["data-positions"]).toBe(original["data-positions"]);
    expect(canvas(tree)["data-camera"]).toBe(original["data-camera"]);
    expect(onSelectionChange).not.toHaveBeenCalled();
  });
  it("retains full A/B evidence and exact hidden parallel selection through local filter and clear", () => {
    const graph = Effect.runSync(
      decodeGraph({
        nodes: sample.nodes,
        relationships: [
          ...sample.relationships,
          {
            id: "reverse-2023",
            source: "1",
            target: "001",
            type: "KNOWS",
            properties: { year: 2023 },
          },
        ],
      }),
    );
    vi.stubGlobal("HTMLElement", FocusTarget);
    const origin = new FocusTarget();
    vi.stubGlobal("document", { activeElement: origin });
    const select = vi.fn();
    const selection = { kind: "relationship" as const, id: "parallel" };
    const workspace = () =>
      render(() =>
        GraphWorkspace({
          graph,
          selection,
          onSelectionChange: select,
        }),
      );
    let tree = workspace();
    const context = tree.props.value as WorkspaceComparison;
    context.pick("a", "001");
    context.pick("b", "1");
    const panels = () => {
      const evidence = elements(tree).find(
        (element) => element.type === EvidencePanel,
      );
      const comparison = elements(tree).find(
        (element) => element.type === ComparisonPanel,
      );
      if (!evidence || !comparison) throw Error("Missing linked panels");
      return {
        evidence: evidence.props as unknown as Parameters<
          typeof EvidencePanel
        >[0],
        comparison: comparison.props as unknown as Parameters<
          typeof ComparisonPanel
        >[0],
      };
    };
    tree = workspace();
    const compare = panels().comparison;
    compare.onChange(
      { ...compare.state, relationshipTypes: ["KNOWS"] },
      {
        type: "options",
        options: { direction: "outgoing", relationshipTypes: ["KNOWS"] },
      },
    );
    function filter(value: ProjectionFilter) {
      panels().evidence.onFilterChange(value);
      tree = workspace();
      const exploration = elements(tree).find(
        (element) => element.type === ExplorationPanel,
      );
      if (!exploration) throw Error("Missing combined exploration");
      const visible = exploration.props.graph as Graph;
      expect(visible.relationships).toBe(
        panels().evidence.projection.relationships,
      );
      expect(visible.nodes).toBe(panels().evidence.projection.nodes);
      expect(exploration.props.provenance).toContain(
        "loaded relationship records visible",
      );
      return panels().evidence.projection as ReturnType<typeof loadedEvidence>;
    }
    const knows = filter({ relationshipType: "KNOWS" });
    expect(knows.counts.visible).toMatchObject({
      relationshipRecords: 3,
      distinctTargets: 2,
    });
    const ada = filter({ relationshipType: "KNOWS", sourceId: "001" });
    expect(ada.counts.visible).toMatchObject({
      relationshipRecords: 2,
      distinctTargets: 1,
    });
    filter({
      relationshipType: "KNOWS",
      sourceId: "001",
      direction: "incoming",
    });
    expect(panels().comparison.visibleNodeIds?.has("001")).toBe(true);
    expect(panels().comparison.visibleNodeIds?.has("1")).toBe(true);
    expect(panels().comparison.visibleRelationshipIds?.has("parallel")).toBe(
      false,
    );
    filter({ relationshipType: "SELF", sourceId: "001" });
    expect(panels().evidence.projection.selection).toMatchObject({
      state: "filtered-out",
      selection,
    });
    expect(panels().comparison.visibleNodeIds?.has("1")).toBe(false);
    expect(panels().comparison.visibleRelationshipIds?.has("parallel")).toBe(
      false,
    );
    const hiddenPanel = ComparisonPanel(panels().comparison);
    const parallel = elements(hiddenPanel).find(
      (element) => element.props.children === '"parallel"',
    );
    if (!parallel) throw Error("Hidden exact evidence missing");
    (parallel.props.onClick as () => void)();
    expect(select).toHaveBeenLastCalledWith(selection);
    const comparison = (tree.props.value as WorkspaceComparison).evidence;
    if (comparison?.status !== "complete")
      throw Error("Lost loaded comparison");
    expect(comparison.value.neighbors).toMatchObject({
      aCount: 1,
      aRelationshipCount: 2,
      bCount: 1,
      bRelationshipCount: 1,
    });
    expect(
      elements(hiddenPanel).some(
        (element) =>
          Array.isArray(element.props.children) &&
          element.props.children.includes(parallel) &&
          element.props.children.includes(" · hidden by display filter"),
      ),
    ).toBe(true);
    expect(filter({ relationshipType: "KNOWS" }).counts.visible).toMatchObject({
      relationshipRecords: 3,
      distinctTargets: 2,
    });
    expect(panels().evidence.projection.selection.state).toBe("visible");
    filter({});
    button(ComparisonPanel(panels().comparison), "Clear comparison")();
    tree = workspace();
    expect((tree.props.value as WorkspaceComparison).evidence).toBeNull();
    expect(select).toHaveBeenLastCalledWith(selection);
    expect(origin.focus).toHaveBeenCalledWith({ preventScroll: true });
  });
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
    // Exploration adds its own recovery effect before comparison registration.
    hooks.effects[1]();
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
