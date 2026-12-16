import type { ComponentProps, ReactElement, ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { GraphWorkspace } from "../inspector/workspace";
import type { Graph } from "../model";
import { TimeControls } from "../time/controls";
import { EvidencePanel } from "./panel";

// Retain real dependency comparisons and functional state updates, without DOM effects.
const hooks = vi.hoisted(() => ({
  scopes: new Map<string, unknown[]>(),
  cells: [] as unknown[],
  index: 0,
}));
vi.mock("@/components/ui/button", () => ({ Button: "button" }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const i = hooks.index++;
    if (!(i in hooks.cells))
      hooks.cells[i] = typeof initial === "function" ? initial() : initial;
    const cells = hooks.cells;
    return [
      cells[i],
      (next: unknown) => {
        cells[i] = typeof next === "function" ? next(cells[i]) : next;
      },
    ];
  },
  useRef: (initial: unknown) => {
    const i = hooks.index++;
    if (!(i in hooks.cells)) hooks.cells[i] = { current: initial };
    return hooks.cells[i];
  },
  useMemo: (create: () => unknown, deps: unknown[]) => {
    const i = hooks.index++;
    const previous = hooks.cells[i] as
      | { deps: unknown[]; value: unknown }
      | undefined;
    if (
      !previous ||
      deps.length !== previous.deps.length ||
      deps.some((d, j) => !Object.is(d, previous.deps[j]))
    )
      hooks.cells[i] = { deps, value: create() };
    return (hooks.cells[i] as { value: unknown }).value;
  },
  useCallback: (callback: unknown, deps: unknown[]) => {
    const i = hooks.index++;
    const previous = hooks.cells[i] as
      | { deps: unknown[]; value: unknown }
      | undefined;
    if (
      !previous ||
      deps.length !== previous.deps.length ||
      deps.some((d, j) => !Object.is(d, previous.deps[j]))
    )
      hooks.cells[i] = { deps, value: callback };
    return (hooks.cells[i] as { value: unknown }).value;
  },
  useId: () => "memo-test",
  useLayoutEffect: () => {},
}));
type Element = ReactElement<Record<string, unknown>>;
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const element = node as Element;
  return [element, ...elements(element.props.children as ReactNode)];
}
function run<T>(scope: string, render: () => T): T {
  if (!hooks.scopes.has(scope)) hooks.scopes.set(scope, []);
  hooks.cells = hooks.scopes.get(scope) as unknown[];
  hooks.index = 0;
  return render();
}
function find(
  tree: ReactNode,
  predicate: (element: Element) => boolean,
): Element {
  const result = elements(tree).find(predicate);
  if (!result) throw Error("Missing element");
  return result;
}
const graph: Graph = {
  nodes: [
    { id: "001", labels: ["Person"], properties: { name: "Ada" } },
    { id: "", labels: [], properties: {} },
  ],
  relationships: [
    {
      id: "r2",
      source: "001",
      target: "001",
      type: "SELF",
      properties: { since: 2020 },
    },
    {
      id: "001",
      source: "001",
      target: "",
      type: "KNOWS",
      properties: { since: "2024-02-29" },
    },
  ],
};
beforeEach(() => hooks.scopes.clear());

it("reuses every row and source option across both unapplied drafts while controls update", () => {
  const select = vi.fn();
  const selection = { kind: "relationship" as const, id: "001" };
  const render = () => {
    const workspace = run("workspace", () =>
      GraphWorkspace({ graph, selection, onSelectionChange: select }),
    );
    const props = find(workspace, (e) => e.type === EvidencePanel)
      .props as ComponentProps<typeof EvidencePanel>;
    const panel = run("panel", () => EvidencePanel(props));
    const controls = run("controls", () =>
      TimeControls(
        find(panel, (e) => e.type === TimeControls).props as ComponentProps<
          typeof TimeControls
        >,
      ),
    );
    return { props, panel, controls };
  };
  let view = render();
  view.props.onTimeChange?.({ type: "field", field: "since" });
  view = render();
  const rows = find(view.panel, (e) => e.type === "tbody").props.children;
  const sourceOptions = find(view.panel, (e) => e.type === "select").props
    .children as unknown[];
  const options = sourceOptions[sourceOptions.length - 1];
  expect(
    elements(rows as ReactNode)
      .filter((e) => e.type === "tr")
      .map((e) => e.key),
  ).toEqual(["001", "r2"]);
  expect(elements(options as ReactNode).map((e) => e.key)).toEqual(["001", ""]);
  for (const [bound, value] of [
    ["start", "2024-02-29"],
    ["end", "2024-03-01"],
  ] as const) {
    const input = elements(view.controls).filter(
      (e) => e.type === "input" && e.props.placeholder === "YYYY-MM-DD",
    )[bound === "start" ? 0 : 1];
    (input.props.onChange as (event: unknown) => void)({ target: { value } });
    const next = render();
    expect(next.props.timeState?.[bound]).toBe(value);
    expect(
      elements(next.controls).filter(
        (e) => e.type === "input" && e.props.placeholder === "YYYY-MM-DD",
      )[bound === "start" ? 0 : 1].props.value,
    ).toBe(value);
    expect(next.props.timeState?.range).toBeNull();
    expect(next.props.projection.relationships).toBe(
      view.props.projection.relationships,
    );
    expect(find(next.panel, (e) => e.type === "tbody").props.children).toBe(
      rows,
    );
    const children = find(next.panel, (e) => e.type === "select").props
      .children as unknown[];
    expect(children[children.length - 1]).toBe(options);
    view = next;
  }
  expect(select).not.toHaveBeenCalled();
});

it("refreshes selection, callbacks, same-ID replacement data, projection and metric drill-down", () => {
  const first = vi.fn();
  const latest = vi.fn();
  let props!: ComponentProps<typeof EvidencePanel>;
  const defaultFilter: ComponentProps<typeof GraphWorkspace>["filter"] = {};
  const workspace = (
    g: Graph,
    callback = first,
    selection: ComponentProps<typeof GraphWorkspace>["selection"] = {
      kind: "relationship",
      id: "001",
    },
    filter = defaultFilter,
  ) => {
    const tree = run("workspace", () =>
      GraphWorkspace({
        graph: g,
        selection,
        onSelectionChange: callback,
        filter,
      }),
    );
    props = find(tree, (e) => e.type === EvidencePanel).props as ComponentProps<
      typeof EvidencePanel
    >;
    return run("panel", () => EvidencePanel(props));
  };
  let panel = workspace(graph);
  const initialProps = props;
  expect(initialProps.graph).toBe(graph);
  expect(initialProps.selection).toEqual({ kind: "relationship", id: "001" });
  const buttons = (tree: ReactNode) =>
    elements(find(tree, (e) => e.type === "tbody")).filter(
      (e) => e.type === "button",
    );
  expect(buttons(panel).map((e) => e.props["aria-pressed"])).toEqual([
    true,
    false,
  ]);
  panel = workspace(graph, latest);
  const callbackProps = props;
  expect(callbackProps.graph).toBe(initialProps.graph);
  expect(callbackProps.projection.relationships).toBe(
    initialProps.projection.relationships,
  );
  expect(callbackProps.selection?.kind).toBe(initialProps.selection?.kind);
  expect(callbackProps.selection?.id).toBe(initialProps.selection?.id);
  expect(initialProps.onSelectionChange).toBe(first);
  expect(callbackProps.onSelectionChange).toBe(latest);
  expect(buttons(panel).map((e) => e.props["aria-pressed"])).toEqual([
    true,
    false,
  ]);
  (buttons(panel)[0].props.onClick as () => void)();
  expect(latest).toHaveBeenCalledExactlyOnceWith({
    kind: "relationship",
    id: "001",
  });
  expect(first).not.toHaveBeenCalled();
  panel = workspace(graph, latest, { kind: "node", id: "001" });
  const kindProps = props;
  expect(kindProps.graph).toBe(callbackProps.graph);
  expect(kindProps.projection.relationships).toBe(
    callbackProps.projection.relationships,
  );
  expect(kindProps.selection?.kind).toBe("node");
  expect(callbackProps.selection?.kind).toBe("relationship");
  expect(kindProps.selection?.id).toBe(callbackProps.selection?.id);
  expect(kindProps.onSelectionChange).toBe(callbackProps.onSelectionChange);
  expect(buttons(panel).map((e) => e.props["aria-pressed"])).toEqual([
    false,
    false,
  ]);
  const replacement: Graph = {
    nodes: graph.nodes.map((n) => ({
      ...n,
      properties: { name: "Updated caption" },
    })),
    relationships: graph.relationships.map((r) => ({
      ...r,
      properties: { since: 2025 },
    })),
  };
  panel = workspace(replacement, latest);
  expect(
    elements(panel)
      .filter((e) => e.type === "code")
      .map((e) => e.props.children),
  ).toEqual(['{"since":2025}', '{"since":2025}']);
  expect(
    elements(panel)
      .filter((e) => e.type === "option")
      .some((e) =>
        JSON.stringify(e.props.children).includes("Updated caption"),
      ),
  ).toBe(true);
  panel = workspace(replacement, latest, null, { relationshipType: "SELF" });
  expect(
    elements(find(panel, (e) => e.type === "tbody"))
      .filter((e) => e.type === "tr")
      .map((e) => e.key),
  ).toEqual(["r2"]);
  panel = workspace(replacement, latest);
  const loopButton = elements(panel).find(
    (e) =>
      e.type === "button" && JSON.stringify(e.props.children).includes("loops"),
  );
  if (!loopButton) throw Error("Missing loop metric");
  (loopButton.props.onClick as () => void)();
  panel = run("panel", () => EvidencePanel(props));
  expect(
    elements(find(panel, (e) => e.type === "tbody"))
      .filter((e) => e.type === "tr")
      .map((e) => e.key),
  ).toEqual(["r2"]);
  expect(
    JSON.stringify(find(panel, (e) => e.type === "caption").props.children),
  ).toContain("Loop records");
});
