import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { Graph } from "../graph/model";
import { SampleWorkspace } from "./sample-workspace";

const initialSelection = vi.hoisted(() => ({ id: "", consumed: false }));

// Seed the active investigation at its owner boundary. Nullable state in the
// sibling tab strip must not consume the selection fixture. Effects, clicks and
// focus behavior remain browser verification gates.
vi.mock("./sample-tabs", async (importOriginal) => {
  const original = await importOriginal<typeof import("./sample-tabs")>();
  return {
    ...original,
    createSampleTabs: (
      ...args: Parameters<typeof original.createSampleTabs>
    ) => {
      const tabs = original.createSampleTabs(...args);
      if (initialSelection.id && !initialSelection.consumed) {
        initialSelection.consumed = true;
        tabs.current().view.selection = {
          kind: "node",
          id: initialSelection.id,
        };
      }
      return tabs;
    },
  };
});

// Static consumer coverage; browser tests own Base UI focus and keyboard behavior.
vi.mock("@/components/ui/button", () => ({
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => (
    <button {...props} />
  ),
}));

vi.mock("../graph/view/workspace-scene", () => ({
  WorkspaceScene: () => <div>Scene integration point</div>,
  InvestigationScene: () => <div>Scene integration point</div>,
}));

const graph: Graph = {
  nodes: ["Ada", "Ada", "Ada (1 of 2)"].map((name, index) => ({
    id: `exact:${index}`,
    labels: ["Person"],
    properties: { name },
  })),
  relationships: [
    {
      id: "directed:edge",
      source: "exact:1",
      target: "exact:0",
      type: "KNOWS",
      properties: {},
    },
  ],
};

it("composes compact details, catalog and diagnostics without losing entity identity", () => {
  const html = renderToStaticMarkup(<SampleWorkspace sample={graph} />);
  expect(html).toContain('aria-label="Open workspaces"');
  expect(html).toContain("New workspace");
  expect(html).toContain('aria-label="Active workspace: Explore"');
  expect(html).toContain("Session drafts only");
  expect(html).toContain('aria-controls="query-details"');
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain('aria-label="Query details" hidden=""');
  expect(html).toContain("Close query details");
  expect(html).toContain("Filters · selective expansion");
  expect(html).toContain("Cypher · read-only preset &amp; parameters");
  expect(html).toContain("Database catalog");
  expect(html).toContain("Read diagnostics");
  expect(html).toContain('aria-label="Session-only query draft"');
  expect(html).toContain("Query draft (session only)");
  expect(html).toContain("History and favorites");
  expect(html).toContain("Offline snapshot");
  expect(html).toContain("Parameters are never saved");
  expect(html).toContain("Open built-in route example");
  expect(html).toContain("Friends of friends · exactly two hops");
  expect(html).toContain("Friends of friends · within two hops");
  expect(html).toContain("Shortest connection");
  expect(html).toContain("Similar nodes");
  expect(html).toContain("Ada (1 of 2) [1]");
  expect(html).toContain("Ada (2 of 2) → Ada (1 of 2) [1]");
  expect(html).toContain('data-entity-id="exact:0"');
  expect(html).toContain('data-entity-id="directed:edge"');
  expect(html).toContain("Scene integration point");
});

it("shares the caption snapshot across repeated consumer renders and replaces it with the graph", () => {
  let reads = 0;
  const snapshot: Graph = {
    nodes: graph.nodes.map((node, index) => ({
      ...node,
      properties: {
        get name() {
          reads += 1;
          return `Person ${index}`;
        },
      },
    })),
    relationships: graph.relationships,
  };
  renderToStaticMarkup(<SampleWorkspace sample={snapshot} />);
  expect(reads).toBe(3);
  renderToStaticMarkup(<SampleWorkspace sample={snapshot} />);
  expect(reads).toBe(3);
  const replacement = renderToStaticMarkup(
    <SampleWorkspace
      sample={{
        nodes: [{ id: "exact:0", labels: [], properties: { name: "Grace" } }],
        relationships: [],
      }}
    />,
  );
  expect(replacement).toContain("Grace");
  expect(replacement).not.toContain("Person 0");
});

it("keeps the compact source caption and exact identity together after reorder and replacement", () => {
  function selected(snapshot: Graph) {
    initialSelection.id = "exact:0";
    initialSelection.consumed = false;
    try {
      return renderToStaticMarkup(<SampleWorkspace sample={snapshot} />);
    } finally {
      initialSelection.id = "";
    }
  }
  for (const snapshot of [
    graph,
    { ...graph, nodes: [...graph.nodes].reverse() },
  ]) {
    const html = selected(snapshot);
    expect(html).toContain(
      "Selected source: Ada (1 of 2) [1] · both · all types",
    );
    expect(html).toContain("Exact source ID");
    expect(html).toContain("&quot;exact:0&quot;");
    expect(html).toContain("Preview expansion request");
    expect(html).toContain("Explore");
    expect(html).toContain("Ada · &quot;exact:0&quot;");
    expect(html).toContain("Exact node ID");
  }
  const html = selected({
    nodes: [{ id: "exact:0", labels: [], properties: { name: "Grace" } }],
    relationships: [],
  });
  expect(html).toContain("Selected source: Grace · both · all types");
  expect(html).not.toContain("Selected source: Ada");
});
