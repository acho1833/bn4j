import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { Graph } from "../graph/model";
import type { ReadClient } from "../graph/query";
import type { SceneStateBinding } from "../graph/view/scene-state";
import type { createSampleTabs } from "./sample-tabs";
import { SampleWorkspace } from "./sample-workspace";

const harness = vi.hoisted(() => ({
  tabs: null as ReturnType<typeof createSampleTabs> | null,
  scenes: [] as { graph: Graph; sceneState?: SceneStateBinding }[],
}));
vi.mock("./sample-tabs", () => ({ createSampleTabs: () => harness.tabs }));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    variant: _variant,
    ...props
  }: ComponentProps<"button"> & { variant?: string }) => <button {...props} />,
}));
vi.mock("../graph/view/workspace-scene", () => {
  const capture = (props: { graph: Graph; sceneState?: SceneStateBinding }) => {
    harness.scenes.push(props);
    return <div>Bound scene</div>;
  };
  return { InvestigationScene: capture, WorkspaceScene: capture };
});

it("wires full canonical graph and retained scene state through real Explore A/B/A composition without reads", async () => {
  const original =
    await vi.importActual<typeof import("./sample-tabs")>("./sample-tabs");
  const graph: Graph = {
    nodes: ["same", "hidden"].map((id) => ({ id, labels: [], properties: {} })),
    relationships: [],
  };
  const initial = vi.fn<ReadClient["initial"]["query"]>();
  const neighborhood = vi.fn<ReadClient["neighborhood"]["query"]>();
  const tabs = original.createSampleTabs(graph, {
    initial: { query: initial },
    neighborhood: { query: neighborhood },
  });
  harness.tabs = tabs;
  const sceneBinding = vi.spyOn(tabs, "scene");
  function render() {
    harness.scenes = [];
    const html = renderToStaticMarkup(<SampleWorkspace sample={graph} />);
    expect(harness.scenes).toHaveLength(1);
    const scene = harness.scenes[0];
    expect(scene.graph).toBe(graph);
    expect(scene.sceneState).toBeDefined();
    if (!scene.sceneState) throw new Error("Missing scene binding");
    expect(sceneBinding.mock.lastCall?.[2]).toEqual(expect.any(Function));
    return { html, binding: scene.sceneState };
  }
  try {
    const a = tabs.current().key;
    const first = render();
    const saved = {
      scope: first.binding.scope,
      camera: { x: 12, y: 34, scale: 2 },
      positions: [
        { id: "same", x: 71, y: 72, pinned: false },
        { id: "hidden", x: 91, y: 92, pinned: true },
      ],
    };
    first.binding.onChange(saved);
    tabs.controller.create();
    const second = render();
    expect(second.binding.initialState).toBeUndefined();
    expect(second.binding.scope.investigationId).not.toBe(
      first.binding.scope.investigationId,
    );
    await tabs.controller.activate(a);
    const returned = render();
    expect(returned.binding.initialState).toBe(saved);
    first.binding.onChange({ ...saved, camera: { x: -1, y: -1, scale: 1 } });
    expect(render().binding.initialState).toBe(saved);
    expect(returned.html).toContain(
      "Camera, pins and placements stay with each investigation",
    );
    expect(returned.html).toContain(
      "local filters stay with each investigation and source",
    );
    expect(initial).not.toHaveBeenCalled();
    expect(neighborhood).not.toHaveBeenCalled();
  } finally {
    harness.tabs = null;
    harness.scenes = [];
  }
});
