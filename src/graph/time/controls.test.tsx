import type { ReactElement, ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { EvidenceGraphContext } from "../evidence/context";
import { EvidencePanel } from "../evidence/panel";
import { evidenceRows } from "../evidence/state";
import type { GraphWorkspaceProps } from "../inspector/workspace";
import { GraphWorkspace } from "../inspector/workspace";
import type { Graph } from "../model";
import { TimeControls } from "./controls";
import { emptyTimeControls, updateTimeControls } from "./controls-state";
import { buildTimeModel } from "./model";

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
  useMemo: (read: () => unknown) => read(),
  useCallback: (callback: unknown) => callback,
  useLayoutEffect: () => {},
  useId: () => "time-test",
}));
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const element = node as ReactElement<Record<string, unknown>>;
  return [element, ...elements(element.props.children as ReactNode)];
}
function find<P>(root: ReactNode, type: unknown): P {
  const found = elements(root).find((element) => element.type === type);
  if (!found) throw Error(`Missing ${String(type)}`);
  return found.props as P;
}
const graph: Graph = {
  nodes: ["A", "B", "C", "D"].map((id) => ({ id, labels: [], properties: {} })),
  relationships: [
    {
      id: "year",
      source: "A",
      target: "B",
      type: "KNOWS",
      properties: { since: 2020 },
    },
    { id: "unknown", source: "A", target: "C", type: "KNOWS", properties: {} },
    { id: "loop", source: "A", target: "A", type: "SELF", properties: {} },
    {
      id: "incoming",
      source: "D",
      target: "A",
      type: "KNOWS",
      properties: { since: "2020-06-01" },
    },
    {
      id: "bad",
      source: "A",
      target: "D",
      type: "KNOWS",
      properties: { since: "2020-02-30" },
    },
  ],
};
afterEach(() => {
  hooks.cells = [];
  hooks.index = 0;
});

it.each([
  [
    "9999-12-31T23:30:00-01:00",
    "year",
    "+010000",
    "+010000-01-01T00:00:00.000Z",
  ],
  [
    "9999-12-31T23:30:00-01:00",
    "month",
    "+010000-01",
    "+010000-01-01T00:00:00.000Z",
  ],
  [
    "9999-12-31T23:30:00-01:00",
    "day",
    "+010000-01-01",
    "+010000-01-01T00:00:00.000Z",
  ],
  ["9999-12-31T23:30:00Z", "year", "9999", "9999-01-01T00:00:00.000Z"],
  ["9999-12-31T23:30:00Z", "month", "9999-12", "9999-12-01T00:00:00.000Z"],
  ["9999-12-31T23:30:00Z", "day", "9999-12-31", "9999-12-31T00:00:00.000Z"],
  ["2024-02-29T12:00:00Z", "week", "2024-02-26", "2024-02-26T00:00:00.000Z"],
] as const)(
  "labels real UTC buckets for %s at %s precision (seed 7174283)",
  (since, granularity, label, start) => {
    const sample: Graph = {
      nodes: graph.nodes.slice(0, 2),
      relationships: [{ ...graph.relationships[0], properties: { since } }],
    };
    const state = { ...emptyTimeControls, field: "since", granularity };
    const time = buildTimeModel(sample, state);
    if (time.kind !== "ready") throw Error("Expected model");
    expect(time.buckets).toHaveLength(1);
    expect(time.buckets[0]).toMatchObject({
      start: Date.parse(start),
      recordIds: ["year"],
      endpointIds: ["A", "B"],
      relationshipRecords: 1,
      uniqueNodes: 2,
    });
    const root = TimeControls({
      graph: sample,
      state,
      time,
      onChange: vi.fn(),
    });
    const histogram = find<{ children: ReactNode }>(root, "ol");
    const spans = elements(histogram.children).filter(
      (element) => element.type === "span",
    );
    expect(spans[0].props.children).toEqual([
      label,
      granularity === "week" ? " week" : "",
    ]);
    const meters = elements(histogram.children).filter(
      (element) => element.type === "meter",
    );
    expect(meters).toHaveLength(1);
    expect(meters[0].props).toMatchObject({
      "aria-label": `${label} relationship records`,
      value: 1,
    });
  },
);

it("runs real field, date, Enter/apply, bucket and clear handlers without replacing applied values on invalid edits", () => {
  let state = emptyTimeControls;
  function render() {
    hooks.index = 0;
    const time =
      state.field === null
        ? null
        : buildTimeModel(graph, { ...state, field: state.field });
    const root = TimeControls({
      graph,
      state,
      time: time?.kind === "ready" ? time : null,
      onChange: (action) => {
        state = updateTimeControls(state, action);
      },
    });
    return elements(root);
  }
  const change = (props: Record<string, unknown>, value: string) =>
    (props.onChange as (event: unknown) => void)({ target: { value } });
  const field = render().filter((element) => element.type === "select")[0];
  change(field.props, "0");
  expect(state.field).toBe("since");
  const dates = () =>
    render().filter(
      (element) => element.type === "input" && element.props.type === "text",
    );
  change(dates()[0].props, "2020-01-01");
  change(dates()[1].props, "2021-01-01");
  const submit = () => {
    const form = render().find((element) => element.type === "form");
    if (!form) throw Error("Missing date form");
    (form.props.onSubmit as (event: unknown) => void)({
      preventDefault: vi.fn(),
    });
  };
  submit();
  expect(state.range).toEqual({ start: 1577836800000, end: 1609459200000 });
  const applied = state.range;
  change(dates()[1].props, "2020-02-30");
  submit();
  expect(state.error).toContain("YYYY-MM-DD");
  expect(state.range).toBe(applied);
  change(dates()[1].props, "2020-01-01");
  submit();
  expect(state.error).toContain("after start");
  const bucket = render().filter((element) => element.type === "select")[1];
  change(bucket.props, "day");
  expect(state.range).toBe(applied);
  expect(state.granularity).toBe("day");
  const clear = render().find(
    (element) => element.props.children === "Clear time range",
  );
  if (!clear) throw Error("Missing clear button");
  (clear.props.onClick as () => void)();
  expect(state).toMatchObject({
    range: null,
    start: "",
    end: "",
    error: null,
    field: "since",
  });
});

it("wires one time membership into graph, evidence and retained inspection, composes filters, clears and rejects stale graph callbacks", () => {
  let currentGraph = graph;
  const selection = { kind: "relationship" as const, id: "unknown" };
  const filter = {
    sourceId: "A",
    direction: "outgoing" as const,
    relationshipType: "KNOWS",
  };
  function render(extra: Partial<GraphWorkspaceProps> = {}) {
    hooks.index = 0;
    const root = GraphWorkspace({
      graph: currentGraph,
      selection,
      onSelectionChange: vi.fn(),
      filter,
      ...extra,
    });
    return {
      root,
      panel: find<Parameters<typeof EvidencePanel>[0]>(root, EvidencePanel),
      visible: find<{ value: Graph }>(root, EvidenceGraphContext).value,
    };
  }
  const edit = (bound: "start" | "end", value: string) =>
    render().panel.onTimeChange?.({ type: "edit", bound, value });
  render().panel.onTimeChange?.({ type: "field", field: "since" });
  edit("start", "2020-01-01");
  edit("end", "2021-01-01");
  render().panel.onTimeChange?.({ type: "apply" });
  const active = render();
  const controls = find<Parameters<typeof TimeControls>[0]>(
    EvidencePanel(active.panel),
    TimeControls,
  );
  expect(controls.state).toBe(active.panel.timeState);
  expect(controls.time).toBe(active.panel.time);
  expect(controls.onChange).toBe(active.panel.onTimeChange);
  expect(active.visible.relationships.map((record) => record.id)).toEqual([
    "year",
  ]);
  expect(active.visible.nodes.map((node) => node.id).sort()).toEqual([
    "A",
    "B",
  ]);
  expect(
    evidenceRows(active.panel.projection.relationships, "records").map(
      (record) => record.id,
    ),
  ).toEqual(["year"]);
  expect(active.panel.projection.selection).toMatchObject({
    state: "filtered-out",
    entity: graph.relationships[1],
  });
  expect(active.panel.time).toMatchObject({
    timeZone: "UTC",
    weekStartsOn: "Monday",
    supportedGranularities: ["year"],
    unknown: { relationshipRecords: 1 },
    invalid: { relationshipRecords: 1 },
    rangeResults: { relationshipRecords: 1, uniqueNodes: 2 },
  });
  expect(
    active.panel.time?.buckets.map((bucket) => [
      new Date(bucket.start).getUTCFullYear(),
      bucket.relationshipRecords,
    ]),
  ).toEqual([[2020, 1]]);
  expect(
    render({
      filter: {
        sourceId: "A",
        direction: "incoming",
        relationshipType: "KNOWS",
      },
    }).visible.relationships.map((record) => record.id),
  ).toEqual(["incoming"]);
  render().panel.onTimeChange?.({ type: "granularity", granularity: "day" });
  expect(render().panel.time?.lowerPrecision.recordIds).toEqual(["year"]);
  expect(render().visible.relationships.map((record) => record.id)).toEqual([
    "year",
  ]);
  edit("start", "2023-01-01");
  edit("end", "2024-01-01");
  render().panel.onTimeChange?.({ type: "apply" });
  expect(render().visible.nodes.map((node) => node.id)).toEqual(["A"]);
  expect(render().panel.time?.rangeResults.uniqueNodes).toBe(0);
  render().panel.onTimeChange?.({ type: "clear" });
  expect(render().visible.relationships.map((record) => record.id)).toEqual([
    "bad",
    "unknown",
    "year",
  ]);
  expect(render().panel.projection.selection.state).toBe("visible");
  expect(render().panel.filter).toBe(filter);
  edit("start", "2020-01-01");
  edit("end", "2021-01-01");
  render().panel.onTimeChange?.({ type: "apply" });
  expect(render().panel.timeState?.range).not.toBeNull();
  const stale = render().panel.onTimeChange;
  currentGraph = {
    ...graph,
    relationships: graph.relationships.map((record) => ({
      ...record,
      properties: {},
    })),
  };
  expect(render().panel.timeState).toEqual(emptyTimeControls);
  stale?.({ type: "field", field: "since" });
  expect(render().panel.timeState).toEqual(emptyTimeControls);
  currentGraph = graph;
  expect(render().panel.timeState).toEqual(emptyTimeControls);
  render().panel.onTimeChange?.({ type: "field", field: "since" });
  const previousSource = render().panel.onTimeChange;
  expect(
    render({ provenance: "Another loaded source" }).panel.timeState,
  ).toEqual(emptyTimeControls);
  previousSource?.({ type: "apply" });
  expect(
    render({ provenance: "Another loaded source" }).panel.timeState,
  ).toEqual(emptyTimeControls);
});

it.each([99, 100])(
  "reaches an exact time key behind %i substring collisions (seed 7174281)",
  (collisions) => {
    const keys = Array.from(
      { length: collisions },
      (_, index) => `a${String(index).padStart(3, "0")}_since`,
    );
    const many: Graph = {
      nodes: graph.nodes.slice(0, 2),
      relationships: [...keys, "since"].map((key) => ({
        id: key,
        source: "A",
        target: "B",
        type: "KNOWS",
        properties: { [key]: "2024-02-29" },
      })),
    };
    let state = emptyTimeControls;
    const onChange = vi.fn(
      (action: Parameters<typeof updateTimeControls>[1]) => {
        state = updateTimeControls(state, action);
      },
    );
    function render() {
      hooks.index = 0;
      const model =
        state.field === null
          ? null
          : buildTimeModel(many, { ...state, field: state.field });
      return elements(
        TimeControls({
          graph: many,
          state,
          time: model?.kind === "ready" ? model : null,
          onChange,
        }),
      );
    }
    const picker = () =>
      render().filter((element) => element.type === "select")[0];
    const options = () =>
      elements(picker()).filter((element) => element.type === "option");
    const search = (value: string) => {
      const input = render().find((element) => element.props.type === "search");
      if (!input) throw Error("Missing field search");
      (input.props.onChange as (event: unknown) => void)({ target: { value } });
    };
    expect(
      options()
        .slice(1)
        .map((option) => option.props.children),
    ).toEqual(
      [...keys, "since"].slice(0, 100).map((key) => JSON.stringify(key)),
    );
    search("since");
    expect(state.field).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(options()).toHaveLength(101);
    const exact = options().filter(
      (option) => option.props.children === JSON.stringify("since"),
    );
    expect(exact).toHaveLength(1);
    const value = String(exact[0].props.value);
    expect(value).not.toBe("");
    expect(value).not.toBe("selected");
    (picker().props.onChange as (event: unknown) => void)({
      target: { value },
    });
    expect(state.field).toBe("since");
    expect(onChange).toHaveBeenCalledExactlyOnceWith({
      type: "field",
      field: "since",
    });
    const model = buildTimeModel(many, { ...state, field: "since" });
    expect(model).toMatchObject({
      kind: "ready",
      unknown: { relationshipRecords: collisions },
      buckets: [
        { start: Date.UTC(2024, 0, 1), relationshipRecords: 1, uniqueNodes: 2 },
      ],
    });
    expect(
      render()
        .filter((element) => element.type === "meter")
        .map((element) => element.props.value),
    ).toEqual([1]);
    search("");
    expect(state.field).toBe("since");
    expect(options()).toHaveLength(collisions === 100 ? 102 : 101);
    expect(
      options().filter(
        (option) => option.props.children === JSON.stringify("since"),
      ),
    ).toHaveLength(1);
    search("since");
    expect(options()).toHaveLength(101);
    expect(new Set(options().map((option) => option.props.children)).size).toBe(
      101,
    );
    search("missing");
    expect(state.field).toBe("since");
    expect(picker().props.value).toBe("selected");
    expect(options().map((option) => option.props.children)).toEqual([
      "Time off",
      JSON.stringify("since"),
    ]);
    expect(onChange).toHaveBeenCalledTimes(1);
  },
);

it("bounds property and bucket rendering while keeping searched opaque fields and later buckets reachable", () => {
  const many: Graph = {
    nodes: graph.nodes,
    relationships: Array.from({ length: 110 }, (_, index) => ({
      id: String(index),
      source: "A",
      target: "B",
      type: "KNOWS",
      properties: {
        [`field${String(index).padStart(3, "0")}`]: 2020,
        "": `2020-${String(Math.floor(index / 28) + 1).padStart(2, "0")}-${String((index % 28) + 1).padStart(2, "0")}`,
      },
    })),
  };
  const state = {
    ...emptyTimeControls,
    field: "",
    granularity: "day" as const,
  };
  const model = buildTimeModel(many, { ...state });
  if (model.kind !== "ready") throw Error("Expected model");
  const time = model;
  const onChange = vi.fn();
  function render() {
    hooks.index = 0;
    return elements(TimeControls({ graph: many, state, time, onChange }));
  }
  const first = render();
  const field = first.filter((element) => element.type === "select")[0];
  expect(
    elements(field).filter((element) => element.type === "option"),
  ).toHaveLength(101);
  expect(first.filter((element) => element.type === "meter")).toHaveLength(48);
  expect(
    first.filter((element) => element.type === "select")[1].props.value,
  ).toBe("day");
  expect(time.supportedGranularities).toEqual(["day", "week", "month", "year"]);
  const next = first.find(
    (element) => element.props.children === "Next buckets",
  );
  if (!next) throw Error("Missing next page");
  (next.props.onClick as () => void)();
  const second = render();
  expect(second.filter((element) => element.type === "meter")).toHaveLength(48);
  expect(
    second.find((element) => element.type === "meter")?.props["aria-label"],
  ).not.toBe(
    first.find((element) => element.type === "meter")?.props["aria-label"],
  );
  const search = second.find((element) => element.props.type === "search");
  if (!search) throw Error("Missing field search");
  (search.props.onChange as (event: unknown) => void)({
    target: { value: "field109" },
  });
  const narrowed = render().filter((element) => element.type === "select")[0];
  (narrowed.props.onChange as (event: unknown) => void)({
    target: { value: "0" },
  });
  expect(onChange).toHaveBeenCalledExactlyOnceWith({
    type: "field",
    field: "field109",
  });
});
