import type { ReactElement, ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { ExplorationHighlight } from "../inspector/exploration-context";
import type { Graph } from "../model";
import { edgePaths } from "./scene";
import { WorkspaceScene } from "./workspace-scene";

// Real JSX handlers with deterministic hook cells; DOM/focus remain open gates.
const hooks = vi.hoisted(() => ({
  cells: [] as unknown[],
  index: 0,
  graph: null as unknown,
  effects: [] as (() => unknown)[],
  paint: vi.fn(),
  highlight: null as ExplorationHighlight | null,
}));
vi.mock("@/components/ui/button", () => ({ Button: "button" }));
vi.mock("../evidence/context", () => ({ useEvidenceGraph: () => hooks.graph }));
vi.mock("../inspector/exploration-context", () => ({
  useExplorationScene: () => ({ highlight: hooks.highlight, restore: 0 }),
}));
vi.mock("../inspector/comparison-workspace", () => ({
  useWorkspaceComparison: () => ({ aId: "A", bId: "B", evidence: {} }),
  comparisonHighlights: () => ({
    nodes: new Map(),
    relationships: new Map([
      ["forward-1", "A only"],
      ["reverse", "B only"],
    ]),
  }),
}));
vi.mock("./canvas", () => ({ paintScene: hooks.paint }));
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
const graph: Graph = {
  nodes: ["A", "B"].map((id) => ({ id, labels: [], properties: {} })),
  relationships: [
    {
      id: "forward-1",
      source: "A",
      target: "B",
      type: "KNOWS",
      properties: {},
    },
    {
      id: "forward-2",
      source: "A",
      target: "B",
      type: "KNOWS",
      properties: {},
    },
    {
      id: "reverse",
      source: "B",
      target: "A",
      type: "MENTORS",
      properties: {},
    },
  ],
};
afterEach(() => {
  hooks.cells = [];
  hooks.graph = null;
  hooks.highlight = null;
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("uses represented visible IDs for counted comparison, pointer hits and exact selection through filter/restore", () => {
  const select = vi.fn();
  const render = () => {
    hooks.index = 0;
    hooks.effects = [];
    return WorkspaceScene({
      graph,
      selection: { kind: "relationship", id: "reverse" },
      onSelectionChange: select,
      theme: "light",
    });
  };
  render();
  // Keep endpoint placement deterministic and leave room for distinct curves.
  hooks.cells[0] = [
    { id: "A", x: 0, y: 0, radius: 32, pinned: true },
    { id: "B", x: 500, y: 0, radius: 32, pinned: false },
  ];
  hooks.cells[1] = { x: 270, y: 260, scale: 0.2 };
  let tree = render();
  const canvas = () => {
    const target = elements(tree).find((element) => element.type === "canvas");
    if (!target) throw Error("Missing canvas");
    return target;
  };
  const strokes: string[] = [];
  const context = {
    strokeStyle: "",
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    setLineDash: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    fillText: vi.fn(),
    stroke() {
      strokes.push(this.strokeStyle);
    },
  };
  vi.stubGlobal("window", { devicePixelRatio: 1 });
  vi.stubGlobal("getComputedStyle", () => ({
    getPropertyValue: (key: string) => key,
    fontFamily: "sans",
  }));
  (canvas().props.ref as { current: unknown }).current = {
    getContext: () => context,
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
  };
  hooks.effects.at(-1)?.();
  const counted = hooks.paint.mock.lastCall?.[6];
  expect(counted).toHaveLength(1);
  expect(counted[0].records).toEqual(graph.relationships);
  expect(counted[0].caption).toContain('"A" → "B": 2');
  expect(counted[0].caption).toContain('"B" → "A": 1');
  // Representative is forward-2, which has no comparison annotation itself.
  expect(counted[0].id).toBe("forward-2");
  expect(strokes).toContain("--chart-2");
  expect(strokes).toContain("--chart-3");
  hooks.highlight = { graph, nodeIds: [], relationshipIds: ["forward-1"] };
  tree = render();
  strokes.length = 0;
  hooks.effects.at(-1)?.();
  // Exact nonrepresentative exploration record follows the counted geometry.
  expect(strokes.filter((color) => color === "--ring")).toHaveLength(3);
  const hit = counted[0].label;
  (canvas().props.onPointerDown as (event: unknown) => void)({
    button: 0,
    clientX: hit.x * 0.2 + 270,
    clientY: hit.y * 0.2 + 260,
    pointerId: 1,
    currentTarget: { setPointerCapture: vi.fn(), focus: vi.fn() },
  });
  (canvas().props.onPointerUp as (event: unknown) => void)({
    clientX: hit.x * 0.2 + 270,
    clientY: hit.y * 0.2 + 260,
  });
  expect(select).not.toHaveBeenCalled();
  tree = render();
  const reverse = elements(tree).find(
    (element) => element.props["aria-pressed"] === true,
  );
  expect(reverse).toBeDefined();
  if (!reverse) throw Error("Missing selected reverse record");
  (reverse.props.onClick as () => void)();
  expect(select).toHaveBeenLastCalledWith({
    kind: "relationship",
    id: "reverse",
  });
  const camera = canvas().props["data-camera"];
  const positions = canvas().props["data-positions"];
  hooks.graph = { nodes: graph.nodes, relationships: [graph.relationships[0]] };
  tree = render();
  expect(canvas().props["data-camera"]).toBe(camera);
  expect(canvas().props["data-positions"]).toBe(positions);
  expect(
    elements(tree).some(
      (element) =>
        Array.isArray(element.props.children) &&
        element.props.children.includes(" · outside current view"),
    ),
  ).toBe(true);
  hooks.graph = graph;
  hooks.cells[1] = { x: 270, y: 260, scale: 2 };
  tree = render();
  strokes.length = 0;
  hooks.effects.at(-1)?.();
  // Expanded curves highlight only the contributing exact relationship.
  expect(strokes.filter((color) => color === "--ring")).toHaveLength(3);
  const paths = edgePaths(
    graph,
    hooks.cells[0] as Parameters<typeof edgePaths>[1],
  );
  for (const path of paths) {
    (canvas().props.onPointerDown as (event: unknown) => void)({
      button: 0,
      clientX: path.label.x * 2 + 270,
      clientY: path.label.y * 2 + 260,
      pointerId: 1,
      currentTarget: { setPointerCapture: vi.fn(), focus: vi.fn() },
    });
    (canvas().props.onPointerUp as (event: unknown) => void)({
      clientX: path.label.x * 2 + 270,
      clientY: path.label.y * 2 + 260,
    });
    expect(select).toHaveBeenLastCalledWith({
      kind: "relationship",
      id: path.id,
    });
  }
});
