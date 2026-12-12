import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionHistory, type HistoryContext } from "./history";
import { SessionControls, type SessionControlsProps } from "./session-controls";
import {
  SessionDraft,
  type SessionDraftProps,
  type SessionDraftValue,
} from "./session-draft";

const hooks = vi.hoisted(() => ({
  state: null as unknown,
  ref: { current: null as unknown },
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useId: () => "draft",
  useRef: () => hooks.ref,
  useState: () => [
    hooks.state,
    (next: unknown) => {
      hooks.state = next;
    },
  ],
}));
vi.mock("./session-controls", () => ({ SessionControls: () => null }));
type Element = ReactElement<Record<string, unknown>>;
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [node, ...elements(node.props.children as ReactNode)];
}
function scope(): HistoryContext {
  return {
    tab: Symbol(),
    source: { kind: "live", connection: Symbol(), database: Symbol() },
  };
}
function setup(initial = "") {
  const context = scope();
  const changed = vi.fn();
  let props: SessionDraftProps = {
    session: createSessionHistory(),
    context,
    value: { context, text: initial },
    onChange: changed,
  };
  let tree: ReactNode;
  function render(patch: Partial<SessionDraftProps> = {}) {
    props = { ...props, ...patch };
    tree = SessionDraft(props);
    return tree;
  }
  function find(predicate: (element: Element) => boolean) {
    const element = elements(tree).find(predicate);
    if (!element) throw Error("Missing control");
    return element;
  }
  function button(label: string) {
    return find((e) => e.type === "button" && e.props.children === label).props
      .onClick as () => void;
  }
  function controls() {
    return find((e) => e.type === SessionControls)
      .props as unknown as SessionControlsProps;
  }
  function restore(text: string | null) {
    controls().onRestoreDraft({
      kind: "inert-draft",
      name: "Named",
      queryText: text,
      parameters: "fresh-input-required",
    });
    render();
  }
  function accept() {
    const value = changed.mock.lastCall?.[0] as SessionDraftValue;
    if (!value) throw Error("No change");
    render({ value });
  }
  render();
  return {
    context,
    changed,
    render,
    find,
    button,
    controls,
    restore,
    accept,
    markup: () => renderToStaticMarkup(tree),
  };
}
beforeEach(() => {
  hooks.state = null;
  hooks.ref.current = null;
});

describe("inert session draft", () => {
  it("restores only intentionally and requires consent on every nonempty replacement", () => {
    const ui = setup();
    expect(ui.changed).not.toHaveBeenCalled();
    ui.restore("RETURN 'first'");
    expect(ui.changed).toHaveBeenCalledExactlyOnceWith({
      context: ui.context,
      text: "RETURN 'first'",
    });
    ui.accept();
    ui.restore("RETURN 'second'");
    expect(ui.changed).toHaveBeenCalledTimes(1);
    expect(ui.markup()).toContain("Discard the current unsaved text");
    ui.button("Cancel discard")();
    ui.render();
    expect(ui.markup()).toContain("RETURN &#x27;first&#x27;");
    ui.restore("RETURN 'second'");
    ui.button("Discard unsaved text")();
    ui.accept();
    ui.restore("RETURN 'third'");
    expect(ui.changed).toHaveBeenCalledTimes(2);
    ui.button("Discard unsaved text")();
    expect(ui.changed.mock.lastCall?.[0].text).toBe("RETURN 'third'");
  });

  it("controls text, confirms clearing, and ignores name-only favorites", () => {
    const ui = setup("unsaved");
    ui.restore(null);
    expect(ui.changed).not.toHaveBeenCalled();
    const edit = ui.find((e) => e.type === "textarea").props.onChange as (
      event: unknown,
    ) => void;
    edit({ target: { value: "edited" } });
    ui.accept();
    expect(ui.controls().draftText).toBe("edited");
    ui.button("Clear draft")();
    ui.render();
    expect(ui.changed).toHaveBeenCalledTimes(1);
    ui.button("Cancel discard")();
    ui.render();
    expect(ui.controls().draftText).toBe("edited");
    ui.button("Clear draft")();
    ui.render();
    ui.button("Discard unsaved text")();
    ui.accept();
    expect(ui.controls().draftText).toBe("");
  });

  it("hides mismatched text immediately and rejects stale restore, edit and discard callbacks", () => {
    const ui = setup("private A");
    const oldRestore = ui.controls().onRestoreDraft;
    const oldEdit = ui.find((e) => e.type === "textarea").props.onChange as (
      event: unknown,
    ) => void;
    ui.restore("replacement");
    const oldDiscard = ui.button("Discard unsaved text");
    const other = { ...ui.context, tab: Symbol() };
    ui.render({ context: other });
    expect(ui.markup()).not.toContain("private A");
    expect(ui.controls().draftText).toBeUndefined();
    oldRestore({
      kind: "inert-draft",
      name: "Old",
      queryText: "stale",
      parameters: "fresh-input-required",
    });
    oldEdit({ target: { value: "stale" } });
    oldDiscard();
    expect(ui.changed).not.toHaveBeenCalled();
    ui.render({ context: ui.context });
    expect(ui.controls().draftText).toBe("private A");
    expect(ui.markup()).not.toContain("Discard the current unsaved text");
  });

  it.each(["database", "connection", "snapshot", "session"])(
    "invalidates confirmation and hidden text on %s replacement",
    (kind) => {
      const ui = setup("private-fixture-839");
      ui.restore("replacement");
      if (kind === "session") ui.render({ session: createSessionHistory() });
      else {
        const source: HistoryContext["source"] =
          kind === "snapshot"
            ? { kind: "offline", snapshot: Symbol() }
            : {
                ...(ui.context.source as Extract<
                  HistoryContext["source"],
                  { kind: "live" }
                >),
                [kind]: Symbol(),
              };
        ui.render({ context: { ...ui.context, source } });
        expect(ui.markup()).not.toContain("private-fixture-839");
      }
      expect(ui.markup()).not.toContain("Discard the current unsaved text");
      expect(ui.changed).not.toHaveBeenCalled();
    },
  );

  it("uses accessible session labels, no execution affordance, and non-submit buttons", () => {
    const ui = setup("text");
    const html = ui.markup();
    expect(html).toContain('for="draft-text"');
    expect(html).toContain("Query draft (session only)");
    expect(html).toContain('aria-describedby="draft-help"');
    expect(
      elements(ui.render())
        .filter((e) => e.type === "button")
        .every((e) => e.props.type === "button"),
    ).toBe(true);
    expect(html).not.toContain("<form");
    expect(html).not.toContain(">Run");
    expect(ui.changed).not.toHaveBeenCalled();
  });
});
