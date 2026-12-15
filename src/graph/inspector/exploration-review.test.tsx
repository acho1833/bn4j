import {
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceScene } from "../view/workspace-scene";
import { type ExplorationQuestion, explore } from "./exploration";
import { explorationExample } from "./exploration-example";
import { ExplorationExampleWorkspace } from "./exploration-example-workspace";
import { ExplorationPanel } from "./exploration-panel";
import { GraphWorkspace } from "./workspace";

// A synchronous hook/worker harness exercises the actual control handlers and
// retained state without claiming browser layout, effects or canvas pixels.
const hooks = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0 }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = initial;
    return [
      hooks.values[index],
      (value: unknown) => {
        hooks.values[index] = value;
      },
    ];
  },
  useRef: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = { current: initial };
    return hooks.values[index];
  },
  useEffect: () => {},
  useLayoutEffect: () => {},
  useId: () => "review-test",
  useMemo: (read: () => unknown) => read(),
  useCallback: (callback: unknown) => callback,
}));
vi.mock("./exploration-context", () => ({
  useExplorationScene: () => null,
  ExplorationProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/ui/button", () => ({ Button: "button" }));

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
function render<T>(component: () => T): T {
  hooks.cursor = 0;
  return component();
}
function control(tree: ReactNode, label: string) {
  const parent = elements(tree).find(
    (node) =>
      node.type === "label" &&
      Children.toArray(node.props.children)[0] === label,
  );
  const select = elements(parent?.props.children).find(
    (node) => node.type === "select",
  );
  if (!select) throw Error(`Missing select ${label}`);
  return (value: string) =>
    (select.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value },
    });
}
function click(tree: ReactNode, text: string) {
  const button = elements(tree).find(
    (node) => node.type === "button" && node.props.children === text,
  );
  if (!button) throw Error(`Missing button ${text}`);
  (button.props.onClick as () => void)();
}
class TestWorker {
  static instances: TestWorker[] = [];
  onmessage?: (event: { data: unknown }) => void;
  onerror?: () => void;
  question?: ExplorationQuestion;
  terminate = vi.fn();
  constructor() {
    TestWorker.instances.push(this);
  }
  postMessage(value: { question: ExplorationQuestion }) {
    this.question = value.question;
  }
  complete() {
    if (!this.question) throw Error("No submitted question");
    this.onmessage?.({
      data: { ok: true, answer: explore(explorationExample, this.question) },
    });
  }
}
beforeEach(() => {
  hooks.values = [];
  TestWorker.instances = [];
  vi.stubGlobal("Worker", TestWorker);
});
afterEach(() => vi.unstubAllGlobals());

describe("review 111 regressions", () => {
  it.each(["edit", "cancel", "failure", "incomplete"])(
    "identifies the saved disconnected target after %s",
    (replacement) => {
      const panel = () =>
        render(() =>
          ExplorationPanel({
            graph: explorationExample,
            selection: { kind: "node", id: "A" },
            onSelectionChange: () => {},
            provenance: "synthetic",
          }),
        );
      control(panel(), "Question")("connection");
      control(panel(), "Connect to")(JSON.stringify(["isolate"]));
      click(panel(), "Explore");
      TestWorker.instances[0].complete();
      control(panel(), "Connect to")(JSON.stringify(["D"]));
      if (replacement !== "edit") {
        click(panel(), "Explore");
        if (replacement === "cancel") click(panel(), "Cancel analysis");
        if (replacement === "failure") TestWorker.instances[1].onerror?.();
        if (replacement === "incomplete")
          TestWorker.instances[1].onmessage?.({
            data: {
              ok: true,
              answer: {
                status: "edge-limit",
                inspectedEdges: 1,
                note: "incomplete",
                rows: [],
              },
            },
          });
      }
      const tree = panel();
      const result = elements(tree).find(
        (node) => node.props.className === "exploration-results",
      );
      const html = renderToStaticMarkup(result);
      expect(html).toContain("Disconnected in the loaded snapshot");
      expect(html).toContain(
        "Connection target: Isolated node · &quot;isolate&quot;",
      );
      expect(html).not.toContain("Connection target: D");
      if (replacement === "cancel") {
        TestWorker.instances[1].complete();
        expect(
          renderToStaticMarkup(
            elements(panel()).find(
              (node) => node.props.className === "exploration-results",
            ),
          ),
        ).toBe(html);
      }
      // A successful replacement must identify D, not retain isolate's identity.
      click(panel(), "Explore");
      TestWorker.instances.at(-1)?.complete();
      const fresh = renderToStaticMarkup(
        elements(panel()).find(
          (node) => node.props.className === "exploration-results",
        ),
      );
      expect(fresh).toContain("Connection target: D · &quot;D&quot;");
      expect(fresh).not.toContain("Disconnected in the loaded snapshot");
    },
  );

  it("forwards changing workspace theme through the open example to its scene", () => {
    for (const theme of ["dark", "light", "dark"] as const) {
      const workspace = render(() =>
        GraphWorkspace({
          graph: explorationExample,
          selection: null,
          onSelectionChange: () => {},
          theme,
        }),
      );
      if (
        theme === "dark" &&
        !elements(workspace).some(
          (node) => node.type === ExplorationExampleWorkspace,
        )
      )
        click(workspace, "Open built-in route example");
      const open = render(() =>
        GraphWorkspace({
          graph: explorationExample,
          selection: null,
          onSelectionChange: () => {},
          theme,
        }),
      );
      const example = elements(open).find(
        (node) => node.type === ExplorationExampleWorkspace,
      );
      expect(example?.props.theme).toBe(theme);
      const saved = hooks.values;
      hooks.values = [];
      const exampleTree = render(() => ExplorationExampleWorkspace({ theme }));
      expect(
        elements(exampleTree).find((node) => node.type === WorkspaceScene)
          ?.props.theme,
      ).toBe(theme);
      hooks.values = saved;
    }
  });
});
