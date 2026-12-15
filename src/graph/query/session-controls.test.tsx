import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionHistory, type HistoryContext } from "./history";
import { SessionControls, type SessionControlsProps } from "./session-controls";

const hooks = vi.hoisted(() => ({
  state: undefined as unknown,
  focus: vi.fn(),
}));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useId: () => "session-controls",
  useRef: () => ({ current: { focus: hooks.focus } }),
  useState: (init: () => unknown) => {
    if (hooks.state === undefined) hooks.state = init();
    return [
      hooks.state,
      (next: unknown) => {
        hooks.state = typeof next === "function" ? next(hooks.state) : next;
      },
    ];
  },
}));

type Control = ReactElement<Record<string, unknown>>;
function elements(node: ReactNode): Control[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [node, ...elements(node.props.children as ReactNode)];
}
function text(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(text).join("");
  if (isValidElement<{ children?: ReactNode }>(node))
    return text(node.props.children);
  return typeof node === "string" || typeof node === "number"
    ? String(node)
    : "";
}
const context = (): HistoryContext => ({
  tab: Symbol(),
  source: { kind: "offline", snapshot: Symbol() },
});
function setup() {
  const session = createSessionHistory();
  const scope = context();
  const restore = vi.fn();
  let props: SessionControlsProps = {
    session,
    context: scope,
    draftText: "RETURN 'private literal'",
    onRestoreDraft: restore,
  };
  let tree: ReactNode;
  function render(patch: Partial<SessionControlsProps> = {}) {
    props = { ...props, ...patch };
    tree = SessionControls(props);
    if (tree === null) tree = SessionControls(props);
    return tree;
  }
  function find(predicate: (element: Control) => boolean) {
    const found = elements(tree).find(predicate);
    if (!found) throw Error("Missing control");
    return found;
  }
  function button(label: string) {
    const control = find(
      (element) =>
        element.type === "button" &&
        (element.props["aria-label"] === label || text(element) === label),
    );
    (control.props.onClick as () => void)();
    render();
  }
  function input(suffix: string, value: string | boolean) {
    const control = find((element) =>
      suffix === "checkbox"
        ? element.props.type === "checkbox"
        : element.props.id === `session-controls-${suffix}`,
    );
    (control.props.onChange as (event: unknown) => void)({
      target: typeof value === "boolean" ? { checked: value } : { value },
    });
    render();
  }
  function preview() {
    (
      find((element) => element.type === "form").props.onSubmit as (
        event: unknown,
      ) => void
    )({ preventDefault: vi.fn() });
    render();
  }
  render();
  return {
    session,
    scope,
    restore,
    render,
    button,
    input,
    preview,
    markup: () => renderToStaticMarkup(tree),
    find,
  };
}

beforeEach(() => {
  hooks.state = undefined;
  hooks.focus.mockClear();
});
describe("session history and favorites controls", () => {
  it("renders metadata and names without hidden text, foreign contexts or automatic callbacks", () => {
    const ui = setup();
    ui.session.record(ui.scope, {
      operation: "initial",
      status: "partial",
      at: 12,
      rows: 3,
    });
    const preview = ui.session.previewFavorite(ui.scope, {
      name: "My favorite",
      includeQueryText: true,
      queryText: "RETURN 'secret'",
    });
    if (!preview.ok) throw Error("fixture");
    ui.session.saveFavorite(ui.scope, preview.value);
    ui.session.record(context(), {
      operation: "cypher",
      status: "error",
      at: 999,
    });
    ui.render();
    expect(ui.markup()).toContain("My favorite");
    expect(ui.markup()).toContain("partial");
    expect(ui.markup()).not.toContain("secret");
    expect(ui.markup()).not.toContain("private literal");
    expect(ui.markup()).not.toContain("999");
    expect(ui.restore).not.toHaveBeenCalled();
    ui.input("search", "secret");
    expect(ui.markup()).not.toContain("My favorite");
    ui.input("search", "my FAVORITE");
    expect(ui.markup()).toContain("My favorite");
  });

  it("requires a named preview and explicit confirmation, then restores an inert draft only on click", () => {
    const ui = setup();
    ui.preview();
    expect(ui.markup()).toContain("Cannot preview");
    ui.input("name", "Investigation");
    ui.preview();
    expect(ui.markup()).toContain("Query text omitted");
    expect(ui.session.searchFavorites(ui.scope)).toHaveLength(0);
    ui.button("Cancel preview");
    ui.input("checkbox", true);
    ui.preview();
    expect(ui.markup()).toContain("private literal");
    expect(ui.markup()).toContain("Parameters omitted");
    ui.button("Save session favorite");
    expect(ui.markup()).not.toContain("private literal");
    expect(ui.restore).not.toHaveBeenCalled();
    ui.button("Restore Investigation as draft");
    expect(ui.restore).toHaveBeenCalledExactlyOnceWith({
      kind: "inert-draft",
      name: "Investigation",
      queryText: "RETURN 'private literal'",
      parameters: "fresh-input-required",
    });
    ui.button("Remove Investigation");
    expect(ui.session.searchFavorites(ui.scope)).toHaveLength(0);
    expect(hooks.focus).toHaveBeenCalled();
  });

  it("clears only the current context and keeps history and favorites independent", () => {
    const ui = setup();
    const other = context();
    for (const scope of [ui.scope, other]) {
      ui.session.record(scope, {
        operation: "initial",
        status: "success",
        at: 1,
      });
      const preview = ui.session.previewFavorite(scope, { name: "Saved" });
      if (preview.ok) ui.session.saveFavorite(scope, preview.value);
    }
    ui.render();
    ui.button("Clear history");
    expect(ui.session.searchHistory(ui.scope)).toHaveLength(0);
    expect(ui.session.searchHistory(other)).toHaveLength(1);
    expect(ui.session.searchFavorites(ui.scope)).toHaveLength(1);
    ui.button("Clear favorites");
    expect(ui.session.searchFavorites(ui.scope)).toHaveLength(0);
    expect(ui.session.searchFavorites(other)).toHaveLength(1);
  });

  it("drops search, opt-in, names and previews when source or session changes", () => {
    const ui = setup();
    ui.input("name", "Sensitive name");
    ui.input("checkbox", true);
    ui.preview();
    ui.render({ context: context() });
    expect(ui.markup()).not.toContain("Sensitive name");
    expect(ui.markup()).not.toContain("private literal");
    expect(ui.markup()).not.toContain("checked");
    ui.input("name", "Other name");
    ui.render({ session: createSessionHistory() });
    expect(ui.markup()).not.toContain("Other name");
  });

  it("uses labeled native keyboard controls and announces failed bounded saves", () => {
    const ui = setup();
    for (let index = 0; index < 32; index++) {
      const preview = ui.session.previewFavorite(ui.scope, {
        name: `Favorite ${index}`,
      });
      if (preview.ok) ui.session.saveFavorite(ui.scope, preview.value);
    }
    ui.input("name", "Overflow");
    ui.preview();
    ui.button("Save session favorite");
    expect(ui.markup()).toContain("Favorite not saved");
    expect(ui.session.searchFavorites(ui.scope)).toHaveLength(32);
    expect(ui.markup()).toContain('role="status"');
    expect(ui.markup()).toContain('for="session-controls-search"');
    expect(ui.markup()).toContain('type="submit"');
    expect(ui.markup()).not.toContain('tabindex="-1"');
  });
});
