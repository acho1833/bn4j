import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { EvidencePanel } from "../graph/evidence/panel";
import type { Graph } from "../graph/model";
import type { ReadClient } from "../graph/query";
import type { createSampleTabs } from "./sample-tabs";
import { SampleWorkspace } from "./sample-workspace";

const harness = vi.hoisted(() => ({
  tabs: null as ReturnType<typeof createSampleTabs> | null,
  evidence: null as ComponentProps<typeof EvidencePanel> | null,
}));
vi.mock("./sample-tabs", () => ({ createSampleTabs: () => harness.tabs }));
vi.mock("@/components/ui/button", () => ({ Button: "button" }));
vi.mock("../graph/view/workspace-scene", () => ({
  InvestigationScene: () => <div>Scene</div>,
}));
vi.mock("../graph/evidence/panel", async (original) => {
  const { EvidencePanel } =
    await original<typeof import("../graph/evidence/panel")>();
  return {
    EvidencePanel: (props: ComponentProps<typeof EvidencePanel>) => {
      harness.evidence = props;
      return <EvidencePanel {...props} />;
    },
  };
});

// Real Explore -> GraphWorkspace -> EvidencePanel consumer and change handler.
// Static remounts exercise session ownership; DOM/focus remain review gates.
it("retains local filters and hidden selection through same-ID A/B/A and reopen, then clears", async () => {
  const { createSampleTabs } =
    await vi.importActual<typeof import("./sample-tabs")>("./sample-tabs");
  const graph: Graph = {
    nodes: ["same", "hidden"].map((id) => ({ id, labels: [], properties: {} })),
    relationships: [
      {
        id: "edge",
        source: "same",
        target: "hidden",
        type: "KNOWS",
        properties: {},
      },
    ],
  };
  const initial = vi.fn<ReadClient["initial"]["query"]>();
  const neighborhood = vi.fn<ReadClient["neighborhood"]["query"]>();
  const tabs = createSampleTabs(graph, {
    initial: { query: initial },
    neighborhood: { query: neighborhood },
  });
  harness.tabs = tabs;
  function render() {
    const html = renderToStaticMarkup(<SampleWorkspace sample={graph} />);
    if (!harness.evidence) throw Error("Missing evidence consumer");
    return { html, ...harness.evidence };
  }
  try {
    const a = tabs.current();
    a.view.selection = { kind: "relationship", id: "edge" };
    const first = render();
    first.onFilterChange({ sourceId: "same", direction: "incoming" });
    expect(render().projection.selection.state).toBe("filtered-out");
    expect(render().projection.counts.visible.relationshipRecords).toBe(0);
    const b = tabs.controller.create();
    const second = render();
    expect(second.filter).toEqual({});
    second.onFilterChange({ relationshipType: "KNOWS" });
    await tabs.controller.activate(a.key);
    first.onFilterChange({ relationshipType: "stale" });
    const returned = render();
    expect(returned.filter).toEqual({
      sourceId: "same",
      direction: "incoming",
    });
    expect(returned.html).toContain("selection is retained");
    tabs.controller.close(a.key);
    expect(render().filter).toEqual({ relationshipType: "KNOWS" });
    await tabs.controller.activate(a.key);
    expect(render().filter).toEqual(returned.filter);
    render().onFilterChange({});
    expect(render().projection.selection.state).toBe("visible");
    expect(render().projection.counts.visible.relationshipRecords).toBe(1);
    expect(a.view.selection).toEqual({ kind: "relationship", id: "edge" });
    await tabs.controller.activate(b);
    expect(render().filter).toEqual({ relationshipType: "KNOWS" });
    expect(initial).not.toHaveBeenCalled();
    expect(neighborhood).not.toHaveBeenCalled();
  } finally {
    harness.tabs = null;
    harness.evidence = null;
  }
});
