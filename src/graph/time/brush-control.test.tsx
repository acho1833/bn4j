import { readFileSync } from "node:fs";
import type { ReactElement, ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { brushRange } from "./brush";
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
function setup(
  dates = ["2020-02-28", "2020-03-02"],
  width = 400,
  granularity: "day" | "week" | "month" | "year" = "day",
) {
  let state = {
    ...emptyTimeControls,
    field: "since" as string | null,
    granularity,
  };
  const graph = {
    nodes: [{ id: "A", labels: [], properties: {} }],
    relationships: dates.map((since, index) => ({
      id: String(index),
      source: "A",
      target: "A",
      type: "SELF",
      properties: { since },
    })),
  };
  const initialModel = buildTimeModel(graph, { field: "since", granularity });
  if (initialModel.kind !== "ready") throw Error("expected ready model");
  let model = initialModel;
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
      getBoundingClientRect: () => ({ left: 0, width }),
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
    resize(next: number) {
      width = next;
    },
    replaceModel() {
      model = { ...model };
    },
    get state() {
      return state;
    },
    get range() {
      if (!state.range) throw Error("expected applied range");
      return state.range;
    },
    replace() {
      state = { ...state };
    },
    apply(start: string, end: string) {
      state = updateTimeControls(state, {
        type: "range",
        range: { start: at(start), end: at(end) },
      }) as typeof state;
    },
  };
}
afterEach(() => {
  hooks.cells = [];
  hooks.index = 0;
  hooks.cleanup = undefined;
});

for (const part of ["start", "end"] as const)
  for (const preview of [false, true])
    for (const wide of [false, true])
      it(`bounds finite extreme ${part} travel with ${preview ? "preview" : "direct release"} on ${wide ? "millennial" : "day"} extent`, () => {
        const h = setup(
          wide ? ["0001-01-01", "9998-12-31"] : ["2020-01-01", "2020-12-31"],
          wide ? 64 : 400,
        );
        h.apply("2020-02-01", "2020-03-01");
        const expected = {
          start: at(
            part === "start"
              ? wide
                ? "0001-01-01"
                : "2020-01-01"
              : "2020-02-01",
          ),
          end: at(
            part === "end"
              ? wide
                ? "9999-01-01"
                : "2021-01-01"
              : "2020-03-01",
          ),
        };
        let root = h.render();
        const x = wide ? 13 : ((part === "start" ? 31 : 60) * 400) / 366 + 8;
        const destination = (part === "start" ? -1 : 1) * (wide ? 3000 : 1e12);
        h.call(root, `time-brush-${part}`, "onPointerDown", h.event(x));
        if (preview) {
          h.call(
            root,
            `time-brush-${part}`,
            "onPointerMove",
            h.event(destination),
          );
          expect(h.changes).not.toHaveBeenCalled();
          root = h.render();
          for (const edge of ["start", "end"] as const) {
            const control = root.find((item) =>
              String(item.props.className).includes(`time-brush-${edge}`),
            );
            expect(control?.props["aria-valuenow"]).toBe(expected[edge]);
            expect(control?.props["aria-valuetext"]).toBe(
              new Date(expected[edge]).toISOString().slice(0, 10),
            );
          }
        }
        h.call(root, `time-brush-${part}`, "onPointerUp", h.event(destination));
        expect(h.range).toEqual(expected);
        expect(h.changes).toHaveBeenCalledTimes(1);
        expect(h.target.releasePointerCapture).toHaveBeenCalledTimes(1);
      });

for (const part of ["start", "end"] as const)
  it(`keeps captured resize width for ${part} preview and release under reflow`, () => {
    const h = setup(["2020-01-01", "2020-12-31"]);
    h.apply("2020-02-01", "2020-03-01");
    let root = h.render();
    h.call(root, `time-brush-${part}`, "onPointerDown", h.event(50));
    h.call(root, `time-brush-${part}`, "onPointerMove", h.event(60));
    root = h.render();
    const values = () =>
      root
        .filter((item) => item.props.role === "slider")
        .map((item) => item.props["aria-valuenow"]);
    expect(values()).toEqual([
      at(part === "start" ? "2020-02-10" : "2020-02-01"),
      at(part === "end" ? "2020-03-11" : "2020-03-01"),
    ]);
    h.resize(200);
    h.call(root, `time-brush-${part}`, "onPointerMove", h.event(60));
    root = h.render();
    expect(values()).toEqual([
      at(part === "start" ? "2020-02-10" : "2020-02-01"),
      at(part === "end" ? "2020-03-11" : "2020-03-01"),
    ]);
    h.call(root, `time-brush-${part}`, "onPointerUp", h.event(60));
    expect(h.range).toEqual({
      start: at(part === "start" ? "2020-02-10" : "2020-02-01"),
      end: at(part === "end" ? "2020-03-11" : "2020-03-01"),
    });
    expect(h.changes).toHaveBeenCalledTimes(1);
    expect(h.target.releasePointerCapture).toHaveBeenCalledTimes(1);
  });

it("cancels resize when track vanishes or owner/model changes", () => {
  for (const part of ["start", "end"] as const)
    for (const change of ["width", "owner", "model"] as const) {
      hooks.cells = [];
      const h = setup(["2020-01-01", "2020-12-31"]);
      h.apply("2020-02-01", "2020-03-01");
      const original = h.range;
      const root = h.render();
      h.call(root, `time-brush-${part}`, "onPointerDown", h.event(50));
      h.call(root, `time-brush-${part}`, "onPointerMove", h.event(60));
      if (change === "width") h.resize(0);
      else {
        if (change === "owner") h.replace();
        else h.replaceModel();
        hooks.cleanup?.();
        h.render();
      }
      h.call(root, `time-brush-${part}`, "onPointerUp", h.event(60));
      h.render();
      expect(h.range).toEqual(original);
      expect(h.changes).not.toHaveBeenCalled();
      expect(h.target.releasePointerCapture).toHaveBeenCalledTimes(1);
    }
});

it("preserves manual coarse offsets and reversal after extreme overshoot", () => {
  for (const size of ["week", "month", "year"] as const)
    for (const part of ["start", "end"] as const)
      for (const reverse of [false, true]) {
        hooks.cells = [];
        const h = setup(["2019-01-01", "2021-12-31"], 400, size);
        h.apply("2020-02-13", "2020-06-19");
        const original = h.range;
        let root = h.render();
        h.call(root, `time-brush-${part}`, "onPointerDown", h.event(50));
        const destination = part === "start" ? -1e12 : 1e12;
        h.call(
          root,
          `time-brush-${part}`,
          "onPointerMove",
          h.event(destination),
        );
        root = h.render();
        h.call(
          root,
          `time-brush-${part}`,
          "onPointerUp",
          h.event(reverse ? 50 : destination),
        );
        expect(h.range).toEqual(
          reverse
            ? original
            : {
                start:
                  part === "start"
                    ? at(size === "week" ? "2018-12-31" : "2019-01-01")
                    : original.start,
                end:
                  part === "end"
                    ? at(size === "week" ? "2022-01-03" : "2022-01-01")
                    : original.end,
              },
        );
        expect(h.changes).toHaveBeenCalledTimes(1);
      }
});

it("keeps separate touch-sized move and edge targets for a subpixel manual range", () => {
  const css = readFileSync(
    new URL("../evidence/panel.css", import.meta.url),
    "utf8",
  );
  const rule = (selector: string) =>
    css.slice(css.indexOf(`${selector} {`)).split("}")[0];
  const declarations = (selector: string) =>
    Object.fromEntries(
      [...rule(selector).matchAll(/([\w-]+):\s*([^;]+);/g)].map((m) => [
        m[1],
        m[2],
      ]),
    );
  // The common button selector has higher specificity than each part class.
  // Its dimensions must not override the separate rows modeled below.
  expect(declarations(".time-brush-track button").top).toBeUndefined();
  expect(declarations(".time-brush-track button").height).toBeUndefined();
  for (const width of [400, 64]) {
    hooks.cells = [];
    const h = setup(["2000-01-01", "2020-01-01"], width);
    h.apply("2010-01-01", "2010-01-02");
    const root = h.render();
    const rects = root
      .filter((item) =>
        String(item.props.className).match(
          /time-brush-(background|selection|handle)/,
        ),
      )
      .map((item) => {
        const classes = String(item.props.className).split(" ");
        const style = Object.assign(
          {},
          declarations(".time-brush-track button"),
          ...classes.map((name) => declarations(`.${name}`)),
          item.props.style,
        ) as Record<string, string>;
        const pixels = (value: string) =>
          value?.endsWith("%")
            ? (parseFloat(value) * width) / 100
            : parseFloat(value || "0");
        const w = Math.max(pixels(style.width), pixels(style["min-width"]));
        const left =
          pixels(style.left) -
          (style.transform === "translateX(-50%)" ? w / 2 : 0);
        return {
          item,
          left,
          top: pixels(style.top),
          width: w,
          height:
            style.height === "100%"
              ? parseFloat(declarations(".time-brush-track").height) - 2
              : pixels(style.height),
          z: Number(style["z-index"] || 0),
        };
      });
    const hit = (x: number, y: number) =>
      rects
        .filter(
          (r) =>
            x > r.left &&
            x < r.left + r.width &&
            y > r.top &&
            y < r.top + r.height,
        )
        .sort((a, b) => a.z - b.z)
        .at(-1)?.item;
    for (const r of rects.filter(
      (r) => r.item.props.className !== "time-brush-background",
    )) {
      expect(hit(r.left + r.width / 2, r.top + r.height / 2)).toBe(r.item);
      expect(r.width).toBeGreaterThanOrEqual(44);
      expect(r.height).toBeGreaterThanOrEqual(44);
    }
    const background = rects.find(
      (r) => r.item.props.className === "time-brush-background",
    );
    expect(hit(1, 1)).toBe(background?.item);
    const focus = declarations(
      ".time-brush .time-brush-track button:focus-visible",
    );
    expect(focus["z-index"]).toBeUndefined();
    expect(parseFloat(focus["outline-offset"])).toBeLessThan(0);
    expect(focus["box-shadow"]).toBe("none");
    h.call(root, "time-brush-selection", "onPointerDown", h.event(width / 2));
    h.call(
      root,
      "time-brush-selection",
      "onPointerMove",
      h.event(width / 2 + 1),
    );
    expect(h.changes).not.toHaveBeenCalled();
    h.call(root, "time-brush-selection", "onPointerUp", h.event(width / 2 + 1));
    expect(h.changes).toHaveBeenCalledTimes(1);
    expect(h.range.end - h.range.start).toBe(86_400_000);
    const moved = h.render();
    h.call(moved, "time-brush-selection", "onPointerDown", {
      ...h.event(width / 2),
      shiftKey: true,
    });
    h.call(
      moved,
      "time-brush-selection",
      "onPointerUp",
      h.event(width / 2 + 2),
    );
    expect(h.changes).toHaveBeenCalledTimes(2);
    expect(h.range.end - h.range.start).toBeGreaterThan(86_400_000);
    const selected = h.render();
    h.call(selected, "time-brush-background", "onPointerDown", h.event(1));
    h.call(selected, "time-brush-background", "onPointerUp", h.event(2));
    expect(h.changes).toHaveBeenCalledTimes(3);
  }
});

it("uses actual resize handlers without off-center grip jumps or intermediate commits", () => {
  for (const manual of [false, true])
    for (const size of ["day", "month"] as const)
      for (const part of ["start", "end"] as const)
        for (const offset of [-8, 8])
          for (const direction of [-1, 1]) {
            hooks.cells = [];
            const h = setup(["2020-01-01", "2020-12-31"], 400, size);
            h.apply(
              manual ? "2020-02-13" : "2020-02-01",
              manual ? "2020-06-19" : "2020-03-01",
            );
            const original = h.range;
            const x =
              (400 * (original[part] - at("2020-01-01"))) /
                (at("2021-01-01") - at("2020-01-01")) +
              offset;
            const root = h.render();
            h.call(root, `time-brush-${part}`, "onPointerDown", h.event(x));
            h.call(
              root,
              `time-brush-${part}`,
              "onPointerMove",
              h.event(x + direction),
            );
            expect(h.changes).not.toHaveBeenCalled();
            h.call(
              root,
              `time-brush-${part}`,
              "onPointerUp",
              h.event(x + direction),
            );
            expect(h.changes).toHaveBeenCalledTimes(1);
            expect(
              direction * (h.range[part] - original[part]),
            ).toBeGreaterThanOrEqual(0);
            expect(
              Math.abs(h.range[part] - original[part]),
            ).toBeLessThanOrEqual((size === "month" ? 31 : 1) * 86_400_000);
            expect(h.range).toEqual(
              brushRange(
                part,
                original,
                original[part],
                original[part] +
                  (direction * (at("2021-01-01") - at("2020-01-01"))) / 400,
                { start: at("2020-01-01"), end: at("2021-01-01") },
                size,
              ),
            );
            expect(h.range[part === "start" ? "end" : "start"]).toBe(
              original[part === "start" ? "end" : "start"],
            );
          }
});

for (const part of ["start", "end"] as const)
  it(`reaches the outer ${part} extent with an offset grip through real handlers`, () => {
    const h = setup(["2020-01-01", "2020-12-31"]);
    h.apply("2020-02-01", "2020-03-01");
    const x = part === "start" ? (31 * 400) / 366 - 8 : (60 * 400) / 366 + 8;
    const root = h.render();
    h.call(root, `time-brush-${part}`, "onPointerDown", h.event(x));
    h.call(
      root,
      `time-brush-${part}`,
      "onPointerUp",
      h.event(part === "start" ? -100 : 500),
    );
    expect(h.range).toEqual({
      start: at(part === "start" ? "2020-01-01" : "2020-02-01"),
      end: at(part === "end" ? "2021-01-01" : "2020-03-01"),
    });
  });

it("retains raw resize travel at both edges and reverses from overshoot with calendar snapping", () => {
  for (const manual of [false, true])
    for (const size of ["day", "month"] as const)
      for (const part of ["start", "end"] as const)
        for (const offset of [-8, 8])
          for (const reverse of [false, true]) {
            hooks.cells = [];
            const h = setup(["2020-01-01", "2020-12-31"], 400, size);
            h.apply(
              manual ? "2020-02-13" : "2020-02-01",
              manual ? "2020-06-19" : "2020-03-01",
            );
            const original = h.range;
            const x =
              (400 * (original[part] - at("2020-01-01"))) / (366 * 86_400_000) +
              offset;
            let root = h.render();
            h.call(root, `time-brush-${part}`, "onPointerDown", h.event(x));
            h.call(
              root,
              `time-brush-${part}`,
              "onPointerMove",
              h.event(part === "start" ? -100 : 500),
            );
            expect(h.changes).not.toHaveBeenCalled();
            root = h.render();
            const destination = reverse
              ? x + (part === "start" ? 10 : -10)
              : part === "start"
                ? -200
                : 600;
            h.call(
              root,
              `time-brush-${part}`,
              "onPointerUp",
              h.event(destination),
            );
            const start = !reverse
              ? "2020-01-01"
              : size === "month"
                ? manual
                  ? "2020-02-13"
                  : "2020-02-01"
                : manual
                  ? "2020-02-22"
                  : "2020-02-10";
            const end = !reverse
              ? "2021-01-01"
              : size === "month"
                ? manual
                  ? "2020-06-19"
                  : "2020-03-01"
                : manual
                  ? "2020-06-10"
                  : "2020-02-21";
            expect(h.range).toEqual({
              start: part === "start" ? at(start) : original.start,
              end: part === "end" ? at(end) : original.end,
            });
            expect(h.range.start).toBeLessThan(h.range.end);
            expect(h.changes).toHaveBeenCalledTimes(1);
            expect(h.target.releasePointerCapture).toHaveBeenCalledTimes(1);
          }
});

it("preserves no-motion identity and displacement for near-edge grips outside the track", () => {
  for (const part of ["start", "end"] as const)
    for (const offset of [-8, 8])
      for (const travel of [0, -100, 100]) {
        hooks.cells = [];
        const h = setup(["2020-01-01", "2020-12-31"]);
        h.apply("2020-01-02", "2020-12-31");
        const original = h.range;
        const x = (part === "start" ? 400 / 366 : (365 * 400) / 366) + offset;
        const root = h.render();
        h.call(root, `time-brush-${part}`, "onPointerDown", h.event(x));
        h.call(root, `time-brush-${part}`, "onPointerUp", h.event(x + travel));
        if (!travel) {
          const action = h.changes.mock.calls[0][0];
          if (action.type !== "range") throw Error("expected range action");
          expect(action.range).toBe(original);
          expect(h.range).toEqual(original);
        } else
          expect(h.range).toEqual({
            start: at(
              part === "start"
                ? travel < 0
                  ? "2020-01-01"
                  : "2020-04-02"
                : "2020-01-02",
            ),
            end: at(
              part === "end"
                ? travel > 0
                  ? "2021-01-01"
                  : "2020-10-01"
                : "2020-12-31",
            ),
          });
      }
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
