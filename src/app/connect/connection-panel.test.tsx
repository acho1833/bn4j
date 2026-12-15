import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Connect } from "./connection";
import { ConnectionPanel } from "./connection-panel";

const hooks = vi.hoisted(() => ({
  slots: [] as unknown[],
  index: 0,
  focus: vi.fn(),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useId: () => "connect-test",
  useMemo: (create: () => unknown) => {
    const index = hooks.index++;
    hooks.slots[index] ??= create();
    return hooks.slots[index];
  },
  useState: (initial: unknown) => {
    const index = hooks.index++;
    if (hooks.slots[index] === undefined) hooks.slots[index] = initial;
    return [
      hooks.slots[index],
      (next: unknown) => {
        hooks.slots[index] = next;
      },
    ];
  },
  useRef: () => {
    const index = hooks.index++;
    hooks.slots[index] ??= { current: { value: "", focus: hooks.focus } };
    return hooks.slots[index];
  },
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) =>
    snapshot(),
  useEffect: (run: () => unknown) => {
    run();
  },
}));
vi.mock("../../components/ui/button", () => ({
  Button: ({ variant, ...props }: Record<string, unknown>) => (
    <button data-variant={variant} {...props} />
  ),
}));
type Element = ReactElement<Record<string, unknown>>;
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [node, ...elements(node.props.children as ReactNode)];
}
function setup(connect: Connect = async () => ({ status: "authentication" })) {
  const synthetic = vi.fn();
  let tree: ReactNode;
  function render() {
    hooks.index = 0;
    tree = ConnectionPanel({
      connect,
      onOpenSynthetic: synthetic,
      recentEndpoints: [
        "bolt+s://recent.example:7777",
        "bolt://user:synthetic@bad.example",
      ],
    });
  }
  function find(predicate: (element: Element) => boolean) {
    const result = elements(tree).find(predicate);
    if (!result) throw Error("Missing element");
    return result;
  }
  function field(name: string) {
    return find((element) => element.props.id === `connect-test-${name}`);
  }
  function input(name: string, value: string) {
    const element = field(name);
    if (name === "password")
      (element.props.ref as { current: { value: string } }).current.value =
        value;
    else
      (element.props.onChange as (event: unknown) => void)({
        target: { value },
      });
    render();
  }
  function click(label: string) {
    const element = find(
      (element) =>
        element.props["aria-label"] === label ||
        element.props.children === label,
    );
    (element.props.onClick as () => void)();
    render();
  }
  function submit() {
    (
      find((element) => element.type === "form").props.onSubmit as (
        event: unknown,
      ) => void
    )({ preventDefault: vi.fn() });
    render();
  }
  render();
  return {
    render,
    field,
    find,
    input,
    click,
    submit,
    synthetic,
    markup: () => renderToStaticMarkup(tree),
  };
}
beforeEach(() => {
  hooks.slots = [];
  hooks.index = 0;
  hooks.focus.mockClear();
});
describe("isolated connection controls with synthetic inputs", () => {
  it("recognizes a padded pasted TLS URL and changes its scheme while keeping the explicit port", () => {
    const ui = setup();
    ui.input("endpoint", " \tNEO4J+S://graph.example:7777 \n");
    const scheme = ui.find(
      (element) => element.props["aria-label"] === "Connection scheme",
    );
    expect(scheme.props.value).toBe("neo4j+s");
    (scheme.props.onChange as (event: unknown) => void)({
      target: { value: "bolt+ssc" },
    });
    ui.render();
    expect(ui.field("endpoint").props.value).toBe(
      "bolt+ssc://graph.example:7777",
    );
  });
  it("renders ordered labels, a masked password, a native submit and a separate synthetic action", () => {
    const ui = setup();
    const html = ui.markup();
    expect(html.indexOf("Connect URL")).toBeLessThan(
      html.indexOf(">Username<"),
    );
    expect(html.indexOf(">Username<")).toBeLessThan(html.indexOf(">Password<"));
    expect(html).toContain('for="connect-test-password"');
    expect(html).toContain('type="password"');
    expect(html).toContain('type="submit"');
    expect(html).toContain('role="status"');
    expect(html).not.toContain("bad.example");
    ui.click("Show password");
    expect(ui.field("password").props.type).toBe("text");
    ui.click("Hide password");
    expect(ui.field("password").props.type).toBe("password");
    ui.click("Open synthetic workspace");
    expect(ui.synthetic).toHaveBeenCalledOnce();
  });
  it("routes Enter and click through one form submission; cancel clears and restores focus", () => {
    const connect = vi.fn(() => new Promise(() => {}));
    const ui = setup(connect);
    ui.input("endpoint", "neo4j+s://graph.example:7777");
    ui.input("username", "demo");
    ui.input("password", "synthetic-only");
    ui.submit();
    ui.submit();
    expect(connect).toHaveBeenCalledTimes(1);
    expect(ui.field("password").props.disabled).toBe(true);
    expect(
      (ui.field("password").props.ref as { current: { value: string } }).current
        .value,
    ).toBe("");
    ui.click("Cancel");
    expect(ui.field("endpoint").props.value).toBe(
      "neo4j+s://graph.example:7777",
    );
    expect(ui.field("username").props.value).toBe("demo");
    expect(hooks.focus).toHaveBeenCalled();
    expect(ui.markup()).toContain("Connection cancelled");
  });
  it("keeps credentials out of markup and recovers after failure", async () => {
    let resolve: (value: unknown) => void = () => {};
    const ui = setup(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    ui.input("endpoint", "bolt://graph.example");
    ui.input("username", "demo");
    ui.input("password", "synthetic-only");
    expect(ui.markup()).not.toContain("synthetic-only");
    ui.submit();
    resolve({ status: "authentication" });
    await vi.waitFor(() => {
      ui.render();
      expect(ui.markup()).toContain("Sign-in failed");
    });
    expect(ui.field("endpoint").props.value).toBe("bolt://graph.example");
    expect(ui.field("username").props.value).toBe("demo");
    expect(
      (ui.field("password").props.ref as { current: { value: string } }).current
        .value,
    ).toBe("");
    expect(hooks.focus).toHaveBeenCalled();
  });
  it.each([
    {
      status: "connected",
      message: "Connected. Your workspace is ready.",
      focus: "connect",
    },
    {
      status: "authentication",
      message:
        "Sign-in failed. Check your username and enter your password again.",
      focus: "password",
    },
  ])(
    "keeps a resubmitted form pending after an old success, then handles newer $status",
    async ({ status, message, focus }) => {
      let resolveOld: (value: unknown) => void = () => {};
      let resolveNew: (value: unknown) => void = () => {};
      const connect = vi
        .fn<Connect>()
        .mockReturnValueOnce(
          new Promise((resolve) => {
            resolveOld = resolve;
          }),
        )
        .mockReturnValueOnce(
          new Promise((resolve) => {
            resolveNew = resolve;
          }),
        );
      const ui = setup(connect);
      const password = ui.field("password").props.ref as {
        current: { value: string; focus: () => void };
      };
      const connectButton = ui.find(
        (element) => element.props.type === "submit",
      ).props.ref as { current: { focus: () => void } };
      const passwordFocus = vi.fn();
      const connectFocus = vi.fn();
      password.current.focus = passwordFocus;
      connectButton.current.focus = connectFocus;
      const announced = () =>
        ui.find((element) => element.props.role === "status").props.children;

      ui.input("endpoint", "neo4j+s://old.example:7777");
      ui.input("username", "demo");
      ui.input("password", "synthetic-old-only");
      ui.click("Show password");
      ui.submit();
      expect(password.current.value).toBe("");
      expect(ui.field("password").props.type).toBe("password");
      ui.click("Cancel");
      expect(connect.mock.calls[0][1].aborted).toBe(true);
      expect(password.current.value).toBe("");
      expect(passwordFocus).toHaveBeenCalledOnce();
      expect(announced()).toBe(
        "Connection cancelled. Enter your password to try again.",
      );

      ui.input("endpoint", "bolt+ssc://new.example:8888");
      ui.input("password", "synthetic-new-only");
      ui.click("Show password");
      passwordFocus.mockClear();
      ui.submit();
      expect(connect).toHaveBeenCalledTimes(2);
      expect(connect.mock.calls[1][0]).toEqual({
        endpoint: "bolt+ssc://new.example:8888",
        username: "demo",
        password: "synthetic-new-only",
      });
      expect(connect.mock.calls[1][1].aborted).toBe(false);
      expect(password.current.value).toBe("");
      expect(ui.field("password").props.type).toBe("password");
      expect(ui.field("password").props.disabled).toBe(true);

      const readOldStatus = vi.fn(() => "connected");
      resolveOld({
        get status() {
          return readOldStatus();
        },
      });
      await vi.waitFor(() => expect(readOldStatus).toHaveBeenCalledOnce());
      ui.render();
      expect(announced()).toBe("Connecting… You can cancel this request.");
      expect(ui.field("endpoint").props.disabled).toBe(true);
      expect(ui.field("password").props.disabled).toBe(true);
      expect(
        ui.find((element) => element.props.type === "submit").props.disabled,
      ).toBe(true);
      expect(
        ui.find((element) => element.props.children === "Cancel"),
      ).toBeDefined();
      expect(passwordFocus).not.toHaveBeenCalled();
      expect(connectFocus).not.toHaveBeenCalled();

      resolveNew({ status, detail: "synthetic-response-only" });
      await vi.waitFor(() => {
        ui.render();
        expect(announced()).toBe(message);
      });
      expect(ui.field("endpoint").props.value).toBe(
        "bolt+ssc://new.example:8888",
      );
      expect(ui.field("username").props.value).toBe("demo");
      expect(password.current.value).toBe("");
      expect(ui.field("password").props.type).toBe("password");
      expect(ui.field("password").props.disabled).toBe(false);
      expect(
        ui.find((element) => element.props.type === "submit").props.disabled,
      ).toBe(false);
      expect(
        focus === "connect" ? connectFocus : passwordFocus,
      ).toHaveBeenCalled();
      expect(
        focus === "connect" ? passwordFocus : connectFocus,
      ).not.toHaveBeenCalled();
      expect(ui.markup()).not.toContain("synthetic-old-only");
      expect(ui.markup()).not.toContain("synthetic-new-only");
      expect(ui.markup()).not.toContain("synthetic-response-only");
      expect(ui.markup()).not.toContain(">Cancel<");
      expect(connect).toHaveBeenCalledTimes(2);
    },
  );
  it("selects host-supplied recent endpoints and changes scheme without duplication", () => {
    const ui = setup();
    const recent = ui.find(
      (element) => element.props["aria-label"] === "Recent endpoint",
    );
    (recent.props.onChange as (event: unknown) => void)({
      target: { value: "bolt+s://recent.example:7777" },
    });
    ui.render();
    const scheme = ui.find(
      (element) => element.props["aria-label"] === "Connection scheme",
    );
    (scheme.props.onChange as (event: unknown) => void)({
      target: { value: "neo4j+ssc" },
    });
    ui.render();
    expect(ui.field("endpoint").props.value).toBe(
      "neo4j+ssc://recent.example:7777",
    );
  });
});
