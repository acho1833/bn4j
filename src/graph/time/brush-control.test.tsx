import type { ReactElement, ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { TimeBrush } from "./brush-control";
import { emptyTimeControls, updateTimeControls } from "./controls-state";
import { buildTimeModel } from "./model";

const hooks = vi.hoisted(() => ({
  cells: [] as unknown[],
  index: 0,
  cleanup: undefined as undefined | (() => void),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useId: () => "brush-test",
  useRef: (initial: unknown) => {
    const index = hooks.index++;
    if (!(index in hooks.cells)) hooks.cells[index] = { current: initial };
    return hooks.cells[index];
  },
  useState: (initial: unknown) => {
    const index = hooks.index++;
    if (!(index in hooks.cells)) hooks.cells[index] = initial;
    return [
      hooks.cells[index],
      (value: unknown) => {
        hooks.cells[index] = value;
      },
    ];
  },
  useLayoutEffect: (effect: () => () => void) => {
    hooks.cleanup = effect();
  },
}));
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const item = node as ReactElement<Record<string, unknown>>;
  return [item, ...elements(item.props.children as ReactNode)];
}
const at = (text: string) => Date.parse(`${text}T00:00:00Z`);
function setup() {
  let state = {
    ...emptyTimeControls,
    field: "since" as string | null,
    granularity: "day" as const,
  };
  const graph = {
    nodes: [{ id: "A", labels: [], properties: {} }],
    relationships: ["2020-02-28", "2020-03-02"].map((since, index) => ({
      id: String(index),
      source: "A",
      target: "A",
      type: "SELF",
      properties: { since },
    })),
  };
  const model = buildTimeModel(graph, { field: "since", granularity: "day" });
  if (model.kind !== "ready") throw Error("expected ready model");
  const changes = vi.fn((action: Parameters<typeof updateTimeControls>[1]) => {
    state = updateTimeControls(state, action) as typeof state;
  });
  const render = () => {
    hooks.index = 0;
    const root = elements(TimeBrush({ state, time: model, onChange: changes }));
    const track = root.find(
      (item) => item.props.className === "time-brush-track",
    );
    (track?.props.ref as { current: unknown }).current = {
      getBoundingClientRect: () => ({ left: 0, width: 400 }),
    };
    return root;
  };
  const target = {
    focus: vi.fn(),
    setPointerCapture: vi.fn(),
    hasPointerCapture: () => true,
    releasePointerCapture: vi.fn(),
  };
  const event = (x: number, pointerId = 1) => ({
    clientX: x,
    pointerId,
    isPrimary: true,
    button: 0,
    currentTarget: target,
    preventDefault: vi.fn(),
  });
  const call = (
    root: ReturnType<typeof render>,
    name: string,
    handler: string,
    value: unknown,
  ) => {
    const control = root.find((item) =>
      String(item.props.className).split(" ").includes(name),
    );
    if (!control) throw Error(`missing ${name}`);
    (control.props[handler] as (value: unknown) => void)(value);
  };
  return {
    render,
    call,
    event,
    changes,
    target,
    get state() {
      return state;
    },
    replace() {
      state = { ...state };
    },
  };
}
afterEach(() => {
  hooks.cells = [];
  hooks.index = 0;
  hooks.cleanup = undefined;
});

it("keeps background reachable before selection and supports pointer move and both edge resizes", () => {
  const h = setup();
  let root = h.render();
  expect(
    root.some((item) => item.props.className === "time-brush-selection"),
  ).toBe(false);
  h.call(root, "time-brush-background", "onPointerDown", h.event(100));
  h.call(root, "time-brush-background", "onPointerUp", h.event(200));
  expect(h.state).toMatchObject({ start: "2020-02-29", end: "2020-03-02" });
  root = h.render();
  h.call(root, "time-brush-selection", "onPointerDown", h.event(150));
  h.call(root, "time-brush-selection", "onPointerUp", h.event(50));
  expect(h.state).toMatchObject({ start: "2020-02-28", end: "2020-03-01" });
  root = h.render();
  h.call(root, "time-brush-start", "onPointerDown", h.event(0));
  h.call(root, "time-brush-start", "onPointerUp", h.event(110));
  expect(h.state.start).toBe("2020-02-29");
  root = h.render();
  h.call(root, "time-brush-end", "onPointerDown", h.event(200));
  h.call(root, "time-brush-end", "onPointerUp", h.event(310));
  expect(h.state.end).toBe("2020-03-03");
});

it("captures reversed pointer create and commits one atomic UTC action only on release", () => {
  const h = setup();
  const root = h.render();
  h.call(root, "time-brush-background", "onPointerDown", h.event(350));
  h.call(root, "time-brush-background", "onPointerMove", h.event(150));
  expect(h.changes).not.toHaveBeenCalled();
  h.call(root, "time-brush-background", "onPointerUp", h.event(150));
  expect(h.changes).toHaveBeenCalledTimes(1);
  expect(h.state).toMatchObject({
    start: "2020-02-29",
    end: "2020-03-03",
    range: { start: at("2020-02-29"), end: at("2020-03-03") },
  });
  expect(h.target.setPointerCapture).toHaveBeenCalledWith(1);
  expect(h.target.releasePointerCapture).toHaveBeenCalledWith(1);
});

it("discards cancellation, lost capture, replacement and stale callbacks", () => {
  for (const cancellation of [
    "onPointerCancel",
    "onLostPointerCapture",
    "replace",
    "cleanup",
  ]) {
    hooks.cells = [];
    const h = setup();
    const root = h.render();
    h.call(root, "time-brush-background", "onPointerDown", h.event(100));
    h.call(root, "time-brush-background", "onPointerUp", h.event(300, 2));
    if (cancellation === "replace") {
      h.replace();
      h.render();
    } else if (cancellation === "cleanup") hooks.cleanup?.();
    else h.call(root, "time-brush-background", cancellation, h.event(300));
    h.call(root, "time-brush-background", "onPointerUp", h.event(300));
    expect(h.changes).not.toHaveBeenCalled();
    if (cancellation === "replace") {
      h.call(root, "time-brush-background", "onPointerDown", h.event(100));
      h.call(root, "time-brush-background", "onPointerUp", h.event(300));
      expect(h.changes).not.toHaveBeenCalled();
    }
  }
});

it("supports keyboard create, start/end resize and range move while retaining controls", () => {
  const h = setup();
  let root = h.render();
  h.call(root, "time-brush-background", "onClick", { detail: 0 });
  root = h.render();
  h.call(root, "time-brush-start", "onKeyDown", {
    key: "ArrowRight",
    preventDefault: vi.fn(),
  });
  expect(h.state.start).toBe("2020-02-29");
  root = h.render();
  h.call(root, "time-brush-end", "onKeyDown", {
    key: "ArrowLeft",
    preventDefault: vi.fn(),
  });
  expect(h.state.end).toBe("2020-03-02");
  root = h.render();
  h.call(root, "time-brush-selection", "onKeyDown", {
    key: "ArrowLeft",
    preventDefault: vi.fn(),
  });
  expect(h.state).toMatchObject({ start: "2020-02-28", end: "2020-03-01" });
  expect(
    h.render().filter((item) => item.props.role === "slider"),
  ).toHaveLength(2);
});
