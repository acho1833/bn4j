import type { ReactElement, ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { EvidenceGraphContext } from "../evidence/context";
import { EvidencePanel } from "../evidence/panel";
import type { Graph } from "../model";
import type { LoadedProjection, ProjectionFilter } from "../model/projection";
import type {
  TimeControlsAction,
  TimeControlsState,
} from "../time/controls-state";
import type { EntitySelection } from "./selection";
import { GraphWorkspace } from "./workspace";

// Retain React's dependency identity semantics, including functional setters.
const hooks = vi.hoisted(() => ({ cells: [] as unknown[], index: 0 }));
vi.mock("@/components/ui/button", () => ({ Button: "button" }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const i = hooks.index++;
    if (!(i in hooks.cells)) hooks.cells[i] = initial;
    return [
      hooks.cells[i],
      (next: unknown) => {
        hooks.cells[i] =
          typeof next === "function" ? next(hooks.cells[i]) : next;
      },
    ];
  },
  useRef: (initial: unknown) => {
    const i = hooks.index++;
    if (!(i in hooks.cells)) hooks.cells[i] = { current: initial };
    return hooks.cells[i];
  },
  useMemo: (read: () => unknown, dependencies: readonly unknown[]) => {
    const i = hooks.index++;
    const previous = hooks.cells[i] as
      | { dependencies: readonly unknown[]; value: unknown }
      | undefined;
    if (
      !previous ||
      dependencies.some(
        (value, index) => !Object.is(value, previous.dependencies[index]),
      )
    ) {
      hooks.cells[i] = { dependencies, value: read() };
    }
    return (hooks.cells[i] as { value: unknown }).value;
  },
  useCallback: (callback: unknown) => callback,
  useLayoutEffect: () => {},
  useId: () => "selection-test",
}));
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const element = node as ReactElement<Record<string, unknown>>;
  return [element, ...elements(element.props.children as ReactNode)];
}
const graph: Graph = {
  nodes: ["a", "b", "c"].map((id) => ({ id, labels: [], properties: {} })),
  relationships: [
    {
      id: "a",
      source: "a",
      target: "b",
      type: "KNOWS",
      properties: { since: "2020" },
    },
    { id: "unknown", source: "b", target: "c", type: "OTHER", properties: {} },
  ],
};
const range = { start: 1577836800000, end: 1609459200000 };
function render(
  selection: EntitySelection | null = null,
  currentGraph = graph,
  filter?: ProjectionFilter,
  provenance = "fixture",
) {
  hooks.index = 0;
  const tree = elements(
    GraphWorkspace({
      graph: currentGraph,
      selection,
      onSelectionChange: vi.fn(),
      filter,
      provenance,
    }),
  );
  const panel = tree.find((element) => element.type === EvidencePanel);
  const context = tree.find((element) => element.type === EvidenceGraphContext);
  if (!panel || !context) throw Error("Missing evidence integration");
  return {
    ...(panel.props as unknown as {
      projection: LoadedProjection<string>;
      time: unknown;
      timeState: TimeControlsState;
      timeKey: number;
      onTimeChange: (action: TimeControlsAction) => void;
    }),
    visibleGraph: context.props.value as Graph,
  };
}
type View = ReturnType<typeof render>;
function sameMembership(before: View, after: View) {
  for (const key of [
    "nodes",
    "relationships",
    "links",
    "representedRecordIds",
    "distinctTargetIds",
    "counts",
  ] as const) {
    expect(after.projection[key], key).toBe(before.projection[key]);
  }
  expect(after.visibleGraph).toBe(before.visibleGraph);
  expect(after.time).toBe(before.time);
}
function selected(
  view: View,
  selection: EntitySelection | null,
  state: string,
) {
  const entity =
    selection?.kind === "node"
      ? graph.nodes.find((node) => node.id === selection.id)
      : graph.relationships.find((record) => record.id === selection?.id);
  expect(view.projection.selection).toEqual(
    !selection
      ? { state }
      : entity
        ? { state, selection, entity }
        : { state, selection },
  );
  if (
    view.projection.selection.state === "visible" ||
    view.projection.selection.state === "filtered-out"
  ) {
    expect(view.projection.selection.entity).toBe(entity);
  }
}
afterEach(() => {
  hooks.cells = [];
});

it("reuses membership after Clear and in an active range while resolving every selection afresh", () => {
  render().onTimeChange({ type: "field", field: "since" });
  render().onTimeChange({ type: "range", range });
  render().onTimeChange({ type: "clear" });
  const cleared = render();
  expect(cleared.timeState.field).toBe("since");
  expect(cleared.timeState.range).toBeNull();
  expect(cleared.projection.representedRecordIds).toEqual(["a", "unknown"]);
  for (const selection of [
    { kind: "node", id: "a" },
    { kind: "relationship", id: "a" },
    { kind: "relationship", id: "unknown" },
    { kind: "node", id: "missing" },
    { kind: "relationship", id: "missing" },
    null,
  ] as const) {
    const view = render(selection);
    selected(
      view,
      selection,
      selection === null
        ? "none"
        : selection.id === "missing"
          ? "missing"
          : "visible",
    );
    sameMembership(cleared, view);
  }
  render().onTimeChange({ type: "range", range });
  const active = render();
  expect(active.projection.representedRecordIds).toEqual(["a"]);
  expect(active.projection.counts.visible).toEqual({
    nodes: 3,
    relationshipRecords: 1,
    distinctTargets: 1,
  });
  expect(active.visibleGraph).not.toBe(cleared.visibleGraph);
  for (const selection of [
    { kind: "node", id: "a" },
    { kind: "relationship", id: "a" },
    { kind: "relationship", id: "unknown" },
    { kind: "relationship", id: "missing" },
    null,
  ] as const) {
    const view = render(selection);
    selected(
      view,
      selection,
      selection === null
        ? "none"
        : selection.id === "unknown"
          ? "filtered-out"
          : selection.id === "missing"
            ? "missing"
            : "visible",
    );
    sameMembership(active, view);
  }
  render().onTimeChange({ type: "clear" });
  selected(
    render({ kind: "relationship", id: "unknown" }),
    { kind: "relationship", id: "unknown" },
    "visible",
  );
  expect(render().projection.representedRecordIds).toEqual(["a", "unknown"]);
});

it("invalidates on filters and time inputs and rejects handlers owned by replaced sessions", () => {
  const disabled = render();
  sameMembership(disabled, render({ kind: "node", id: "a" }));
  disabled.onTimeChange({ type: "field", field: "since" });
  const enabled = render();
  expect(enabled.time).not.toBeNull();
  enabled.onTimeChange({ type: "granularity", granularity: "month" });
  const month = render();
  expect(month.time).not.toBe(enabled.time);
  month.onTimeChange({ type: "range", range });
  const filter = { relationshipType: "OTHER" };
  const filtered = render({ kind: "node", id: "a" }, graph, filter);
  selected(filtered, { kind: "node", id: "a" }, "filtered-out");
  expect(filtered.projection.representedRecordIds).toEqual([]);
  expect(filtered.visibleGraph).not.toBe(month.visibleGraph);
  sameMembership(
    filtered,
    render({ kind: "relationship", id: "unknown" }, graph, filter),
  );
  filtered.onTimeChange({ type: "clear" });
  expect(render(null, graph, filter).projection.representedRecordIds).toEqual([
    "unknown",
  ]);
  const old = render();
  const replacement: Graph = {
    nodes: [...graph.nodes],
    relationships: [...graph.relationships],
  };
  const fresh = render(null, replacement);
  expect(fresh.visibleGraph).not.toBe(old.visibleGraph);
  expect(fresh.timeState.field).toBeNull();
  expect(fresh.timeKey).toBe(old.timeKey + 1);
  old.onTimeChange({ type: "field", field: "since" });
  expect(render(null, replacement).timeState.field).toBeNull();
  fresh.onTimeChange({ type: "field", field: "since" });
  expect(render(null, replacement).timeState.field).toBe("since");
  const owner = render(null, replacement);
  const changedScope = render(
    null,
    replacement,
    undefined,
    "replacement scope",
  );
  expect(changedScope.timeState.field).toBeNull();
  owner.onTimeChange({ type: "field", field: "since" });
  expect(
    render(null, replacement, undefined, "replacement scope").timeState.field,
  ).toBeNull();
});
