import type { ReactElement, ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { EvidencePanel } from "../evidence/panel";
import type { Graph } from "../model";
import type { ProjectionFilter } from "../model/projection";
import { GraphWorkspace } from "./workspace";

// Real component handlers with retained hook cells; no browser or DOM effects.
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
        hooks.cells[i] = next;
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
  useId: () => "filter-test",
}));
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const element = node as ReactElement<Record<string, unknown>>;
  return [element, ...elements(element.props.children as ReactNode)];
}
const graph: Graph = { nodes: [], relationships: [] };
function render(
  filter?: ProjectionFilter,
  onFilterChange?: (filter: ProjectionFilter) => void,
) {
  hooks.index = 0;
  const root = GraphWorkspace({
    graph,
    selection: null,
    onSelectionChange: vi.fn(),
    filter,
    onFilterChange,
  });
  const evidence = elements(root).find(
    (element) => element.type === EvidencePanel,
  );
  if (!evidence) throw Error("Missing EvidencePanel");
  return evidence.props as {
    filter: ProjectionFilter;
    onFilterChange: (filter: ProjectionFilter) => void;
  };
}
afterEach(() => {
  hooks.cells = [];
});

it("preserves uncontrolled defaults, local edits and clear without requiring a callback", () => {
  expect(render().filter).toEqual({});
  render().onFilterChange({
    sourceId: "",
    direction: "both",
    relationshipType: "",
  });
  expect(render().filter).toEqual({
    sourceId: "",
    direction: "both",
    relationshipType: "",
  });
  render().onFilterChange({});
  expect(render().filter).toEqual({});
});

it("uses controlled value, emits only explicit edits and accepts parent replacements without emissions", () => {
  const change = vi.fn();
  const a = { relationshipType: "A" };
  const b = { relationshipType: "B" };
  expect(render(a, change).filter).toBe(a);
  render(a, change).onFilterChange(b);
  expect(change).toHaveBeenCalledExactlyOnceWith(b);
  expect(render(a, change).filter).toBe(a);
  expect(render(b, change).filter).toBe(b);
  expect(change).toHaveBeenCalledTimes(1);
  // A read-only controlled caller also remains safe.
  render(a).onFilterChange({});
  expect(render(a).filter).toBe(a);
});
