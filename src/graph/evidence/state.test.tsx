import { Effect } from "effect";
import {
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GraphWorkspace } from "../inspector/workspace";
import { decodeGraph, type Graph, mergeGraph } from "../model";
import type { ProjectionFilter } from "../model/projection";
import { initialPositions, reconcilePositions } from "../view/scene";
import { WorkspaceScene } from "../view/workspace-scene";
import { EvidencePanel } from "./panel";
import { evidenceRows, loadedEvidence } from "./state";

const hooks = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0 }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values))
      hooks.values[index] = typeof initial === "function" ? initial() : initial;
    return [
      hooks.values[index],
      (next: unknown) => {
        hooks.values[index] =
          typeof next === "function" ? next(hooks.values[index]) : next;
      },
    ];
  },
  useRef: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = { current: initial };
    return hooks.values[index];
  },
  useId: () => "evidence-test",
  useMemo: (create: () => unknown) => create(),
  useCallback: (callback: unknown) => callback,
  useContext: () => null,
  useEffect: () => {},
  useLayoutEffect: () => {},
}));
vi.mock("@/components/ui/button", () => ({ Button: "button" }));
vi.mock("./context", () => ({
  useEvidenceGraph: () => ({ nodes: [], relationships: [] }),
  EvidenceGraphContext: "evidence-provider",
}));

const raw: Graph = {
  nodes: [
    { id: "001", labels: ["Person"], properties: { name: "Ada" } },
    { id: "1", labels: ["Person"], properties: { name: "Grace" } },
    { id: "duplicate", labels: ["Person"], properties: { name: "Ada" } },
    { id: "", labels: [], properties: {} },
  ],
  relationships: [
    {
      id: "001",
      source: "001",
      target: "1",
      type: "KNOWS",
      properties: { year: 2020 },
    },
    {
      id: "r22",
      source: "001",
      target: "1",
      type: "KNOWS",
      properties: { year: 2022 },
    },
    {
      id: "r23",
      source: "1",
      target: "001",
      type: "KNOWS",
      properties: { year: 2023 },
    },
    {
      id: "self",
      source: "duplicate",
      target: "duplicate",
      type: "SELF",
      properties: {},
    },
    {
      id: "mentor",
      source: "duplicate",
      target: "",
      type: "MENTORS",
      properties: {},
    },
    { id: "", source: "", target: "", type: "", properties: {} },
  ],
};
const graph = Effect.runSync(decodeGraph(raw));
type Element = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
function elements(tree: ReactNode): Element[] {
  return Children.toArray(tree).flatMap((child) =>
    isValidElement(child)
      ? [
          child as Element,
          ...elements((child.props as Element["props"]).children),
        ]
      : [],
  );
}
beforeEach(() => {
  hooks.values = [];
  hooks.cursor = 0;
});

describe("loaded evidence adapter and controls", () => {
  it("wires the same exact projection into canvas, list and panel while retaining hidden inspection", () => {
    const selection = { kind: "relationship" as const, id: "r23" };
    const onSelectionChange = vi.fn();
    const workspace = () => {
      hooks.cursor = 0;
      return GraphWorkspace({ graph, selection, onSelectionChange });
    };
    const panel = (tree: ReactNode) => {
      const value = elements(tree).find(
        (element) => element.type === EvidencePanel,
      );
      if (!value) throw Error("Missing panel adapter");
      return value.props;
    };
    (panel(workspace()).onFilterChange as (filter: ProjectionFilter) => void)({
      relationshipType: "KNOWS",
      sourceId: "001",
    });
    const tree = workspace();
    const props = panel(tree);
    const projection = props.projection as ReturnType<typeof loadedEvidence>;
    const canvas = elements(tree).find(
      (element) => element.type === "evidence-provider",
    );
    if (!canvas) throw Error("Missing canvas adapter");
    expect((canvas.props.value as Graph).relationships).toBe(
      projection.relationships,
    );
    expect(
      elements(tree)
        .filter((element) => element.props["data-kind"] === "relationship")
        .map((element) => element.props["data-entity-id"]),
    ).toEqual(projection.representedRecordIds);
    expect(projection.selection.state).toBe("filtered-out");
    expect(
      elements(tree).some((element) => element.props.id === "entity-inspector"),
    ).toBe(true);
    expect(onSelectionChange).not.toHaveBeenCalled();
    (props.onFilterChange as (filter: ProjectionFilter) => void)({
      relationshipType: "KNOWS",
    });
    expect(
      (panel(workspace()).projection as ReturnType<typeof loadedEvidence>)
        .selection.state,
    ).toBe("visible");
  });
  it("deduplicates repeated query rows before 3/2 → 2/1 → 3/2 without losing record identity", () => {
    const repeated = Effect.runSync(mergeGraph(graph, raw));
    const filter = { relationshipType: "KNOWS" };
    const all = loadedEvidence(repeated, "Partial retained page", filter);
    const ada = loadedEvidence(repeated, all.scope, {
      ...filter,
      sourceId: "001",
    });
    expect([
      all.counts.visible.relationshipRecords,
      all.counts.visible.distinctTargets,
    ]).toEqual([3, 2]);
    expect([
      ada.counts.visible.relationshipRecords,
      ada.counts.visible.distinctTargets,
    ]).toEqual([2, 1]);
    expect(loadedEvidence(repeated, all.scope, filter)).toEqual(all);
    expect(
      evidenceRows(all.relationships, "targets").map((row) => row.id),
    ).toEqual(["001", "r22", "r23"]);
    expect(ada.relationships.map((row) => row.properties.year)).toEqual([
      2020, 2022,
    ]);
    for (const row of ada.relationships)
      expect(row).toBe(
        repeated.relationships.find((item) => item.id === row.id),
      );
    expect(all.scope).toBe("Partial retained page");
    expect(all.counts.loaded.relationshipRecords).toBe(6);
  });

  it("keeps duplicate names, empty IDs/types, loops and original incoming targets distinct", () => {
    expect(
      loadedEvidence(graph, "partial", {
        sourceId: "duplicate",
        relationshipType: "KNOWS",
      }).relationships,
    ).toEqual([]);
    const incoming = loadedEvidence(graph, "partial", {
      sourceId: "001",
      direction: "incoming",
      relationshipType: "KNOWS",
    });
    expect(incoming.distinctTargetIds).toEqual(["001"]);
    expect(incoming.relationships.map((row) => row.id)).toEqual(["r23"]);
    const empty = loadedEvidence(graph, "partial", {
      sourceId: "",
      relationshipType: "",
      direction: "both",
    });
    expect(
      evidenceRows(empty.relationships, "loops").map((row) => row.id),
    ).toEqual([""]);
    expect(empty.counts.visible.relationshipRecords).toBe(1);
  });

  it("retains exact hidden selection and pinned positions through filter and clear", () => {
    const selection = { kind: "relationship" as const, id: "001" };
    const hidden = loadedEvidence(
      graph,
      "partial",
      { sourceId: "duplicate" },
      selection,
    );
    expect(hidden.selection.state).toBe("filtered-out");
    const restored = loadedEvidence(graph, "partial", {}, selection);
    expect(restored.selection).toMatchObject({ state: "visible", selection });
    const pinned = initialPositions(graph).map((node) => ({
      ...node,
      x: node.x + 99,
      pinned: true,
    }));
    const filteredGraph = {
      nodes: hidden.nodes,
      relationships: hidden.relationships,
    };
    expect(reconcilePositions(filteredGraph, pinned)).toBe(pinned);
    expect(reconcilePositions(graph, pinned)).toBe(pinned);
  });

  it("recovers placements from loaded graph so hidden pins and camera survive", () => {
    const pinned = initialPositions(graph).map((node) => ({
      ...node,
      x: node.x + 99,
      pinned: true,
    }));
    // Causal control for the old filtered recovery: every hidden pin disappears.
    expect(initialPositions({ nodes: [], relationships: [] })).toEqual([]);
    const scene = () => {
      hooks.cursor = 0;
      return WorkspaceScene({
        graph,
        selection: null,
        onSelectionChange: () => {},
        theme: "dark",
      });
    };
    scene();
    hooks.values[0] = pinned;
    const camera = hooks.values[1];
    const recover = elements(scene()).find(
      (element) => element.props.children === "Recover free placements",
    );
    if (!recover) throw Error("Missing recovery control");
    (recover.props.onClick as () => void)();
    expect(hooks.values[0]).toEqual(pinned);
    expect(hooks.values[1]).toBe(camera);
  });

  it("uses exact indexed controls and discloses contributing records with ungrouped years", () => {
    let filter: ProjectionFilter = { relationshipType: "KNOWS" };
    const select = vi.fn();
    const panel = () => {
      hooks.cursor = 0;
      return EvidencePanel({
        graph,
        projection: loadedEvidence(graph, "Partial page 1", filter),
        filter,
        onFilterChange: (next) => {
          filter = next;
        },
        selection: { kind: "relationship", id: "r22" },
        onSelectionChange: select,
      });
    };
    const source = elements(panel()).find(
      (element) => element.type === "select",
    );
    if (!source) throw Error("Missing source control");
    (source.props.onChange as (event: { target: { value: string } }) => void)({
      target: {
        value: String(graph.nodes.findIndex((node) => node.id === "001")),
      },
    });
    expect(filter.sourceId).toBe("001");
    let tree = panel();
    const details = elements(tree).find(
      (element) => element.type === "details",
    );
    const table = elements(tree).find(
      (element) => element.props.className === "evidence-table",
    );
    if (!details || !table) throw Error("Missing evidence disclosure");
    const focus = vi.fn();
    (details?.props.ref as { current: unknown }).current = {
      open: false,
      scrollTop: 0,
      clientTop: 0,
      clientHeight: 260,
      getBoundingClientRect: () => ({ top: 268 }),
    };
    (table?.props.ref as { current: unknown }).current = {
      focus,
      getBoundingClientRect: () => ({ top: 540, bottom: 690 }),
    };
    const counts = elements(tree).filter(
      (element) => element.props["aria-controls"] === "evidence-test",
    );
    (counts[1].props.onClick as () => void)();
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(
      (details.props.ref as { current: { open: boolean } }).current.open,
    ).toBe(true);
    tree = panel();
    const row = elements(tree).find(
      (element) =>
        element.type === "button" &&
        element.props.children === JSON.stringify("r22"),
    );
    if (!row) throw Error("Missing exact record row");
    (row.props.onClick as () => void)();
    expect(select).toHaveBeenCalledWith({ kind: "relationship", id: "r22" });
    expect(row?.props["aria-pressed"]).toBe(true);
    const html = renderToStaticMarkup(tree);
    expect(html).toContain("All records contributing to distinct targets");
    expect(html).toContain("2020");
    expect(html).toContain("2022");
    expect(html).not.toContain("2,020");
    expect(html).toContain("Partial page 1");
    expect(html).toContain("Local filters never fetch");
    (source.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: "" },
    });
    expect(
      loadedEvidence(graph, "partial", filter).counts.visible
        .relationshipRecords,
    ).toBe(3);
    const clear = elements(panel()).find(
      (element) => element.props.children === "Clear local filters",
    );
    if (!clear) throw Error("Missing clear control");
    (clear.props.onClick as () => void)();
    expect(filter).toEqual({});
  });

  it("reveals clipped keyboard count contributions only inside the disclosure on every activation", () => {
    const onSelectionChange = vi.fn();
    const tree = EvidencePanel({
      graph,
      projection: loadedEvidence(graph, "partial", {
        relationshipType: "KNOWS",
      }),
      filter: { relationshipType: "KNOWS" },
      onFilterChange: vi.fn(),
      selection: { kind: "relationship", id: "r23" },
      onSelectionChange,
    });
    const details = elements(tree).find(
      (element) => element.type === "details",
    );
    const table = elements(tree).find(
      (element) => element.props.className === "evidence-table",
    );
    if (!details || !table) throw Error("Missing evidence disclosure");
    // Recorded 390×844 clipping geometry; layout itself needs rendered QA.
    const scroller = {
      open: false,
      scrollTop: 0,
      clientTop: 0,
      clientHeight: 260,
      getBoundingClientRect: () => ({ top: 268 }),
    };
    const focus = vi.fn();
    const contribution = {
      focus,
      getBoundingClientRect: () => ({
        top: 540 - scroller.scrollTop,
        bottom: 690 - scroller.scrollTop,
      }),
    };
    (details.props.ref as { current: unknown }).current = scroller;
    (table.props.ref as { current: unknown }).current = contribution;
    const counts = elements(tree).filter(
      (element) => element.props["aria-controls"] === "evidence-test",
    );
    // Native buttons dispatch onClick for keyboard activation, including repeats.
    for (const count of [...counts, counts[0]]) {
      scroller.scrollTop = 0;
      (count.props.onClick as () => void)();
      expect(scroller.open).toBe(true);
      expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
      expect(contribution.getBoundingClientRect().top).toBeGreaterThan(268);
      expect(contribution.getBoundingClientRect().bottom).toBeLessThan(528);
    }
    expect(focus).toHaveBeenCalledTimes(4);
    expect(onSelectionChange).not.toHaveBeenCalled();
  });
});
