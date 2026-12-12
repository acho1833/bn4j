import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Graph } from "../model";
import {
  ExplorationEpoch,
  type ExplorationQuestion,
  explore,
} from "./exploration";
import { explorationExample } from "./exploration-example";
import { ExplorationExampleWorkspace } from "./exploration-example-workspace";
import { ExplorationPanel } from "./exploration-panel";
import { GraphWorkspace } from "./workspace";

vi.mock("@/components/ui/button", () => ({ Button: "button" }));

const ask = (
  overrides: Partial<ExplorationQuestion> = {},
): ExplorationQuestion => ({
  source: "A",
  target: "D",
  kind: "exactly-two",
  direction: "outgoing",
  exhaustive: false,
  ...overrides,
});

describe("loaded exploration integration", () => {
  it("keeps example and retained workspace accessibility IDs distinct", () => {
    const html = renderToStaticMarkup(
      <>
        <GraphWorkspace
          graph={explorationExample}
          selection={null}
          onSelectionChange={() => {}}
        />
        <ExplorationExampleWorkspace />
      </>,
    );
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("distinguishes shortest distance two from a two-edge walk and keeps provenance", () => {
    expect(explore(explorationExample, ask()).rows).toEqual([]);
    const answer = explore(
      explorationExample,
      ask({ relationshipTypes: ["ROUTE"] }),
    );
    expect(answer.status).toBe("complete");
    expect(answer.rows).toEqual([
      {
        nodeId: "D",
        distance: 2,
        intermediaryCount: 2,
        path: { nodeIds: ["A", "B", "D"], relationshipIds: ["ab", "bd"] },
      },
    ]);
    expect(
      explore(explorationExample, ask({ kind: "within-two" })).rows.map(
        (row) => row.nodeId,
      ),
    ).toEqual(["B", "C", "D"]);
    expect(
      explore(explorationExample, ask({ kind: "connection" })).rows[0].path
        ?.relationshipIds,
    ).toEqual(["shortcut"]);
  });

  it("retains stored reverse direction and separates disconnected, missing and cancelled", () => {
    expect(
      explore(
        explorationExample,
        ask({ kind: "connection", direction: "incoming" }),
      ).rows[0].path?.relationshipIds,
    ).toEqual(["reverse"]);
    expect(
      explore(
        explorationExample,
        ask({ kind: "connection", target: "isolate" }),
      ),
    ).toMatchObject({
      status: "complete",
      rows: [],
      note: expect.stringContaining("Disconnected in the loaded snapshot"),
    });
    expect(explore(explorationExample, ask({ source: "missing" })).status).toBe(
      "missing-input",
    );
    expect(explore(explorationExample, ask(), () => true)).toMatchObject({
      status: "cancelled",
      rows: [],
    });
  });

  it("explains shared neighbors without counting parallel edges as neighbors", () => {
    const answer = explore(
      explorationExample,
      ask({ kind: "similar", relationshipTypes: ["ROUTE"] }),
    );
    const b = answer.rows.find((row) => row.nodeId === "B")?.similarity;
    const c = answer.rows.find((row) => row.nodeId === "C")?.similarity;
    expect(b?.score).toBe(0);
    expect(c?.score).toBe(0);
    const fromB = explore(
      explorationExample,
      ask({ source: "B", kind: "similar", relationshipTypes: ["ROUTE"] }),
    );
    expect(fromB.rows[0]).toMatchObject({
      nodeId: "C",
      similarity: {
        score: 1,
        intersectionCount: 1,
        unionCount: 1,
        sharedNeighbors: [
          {
            nodeId: "D",
            sourceRelationshipIds: ["bd"],
            candidateRelationshipIds: ["cd"],
          },
        ],
      },
    });
    expect(answer.rows).toHaveLength(4);
  });

  it("retains every candidate across the 1,000 row API boundary", () => {
    const graph: Graph = {
      nodes: Array.from({ length: 2_005 }, (_, i) => ({
        id: String(i),
        labels: [],
        properties: {},
      })),
      relationships: [],
    };
    const answer = explore(graph, ask({ source: "0", kind: "similar" }));
    expect(answer.status).toBe("complete");
    expect(new Set(answer.rows.map((row) => row.nodeId)).size).toBe(2_004);
    expect(answer.rows.every((row) => row.similarity?.score === 0)).toBe(true);
    expect(answer.inspectedEdges).toBe(0);
  });

  it("invalidates replaced and cancelled epochs", () => {
    const epoch = new ExplorationEpoch();
    const first = epoch.next();
    expect(epoch.accepts(first)).toBe(true);
    const second = epoch.next();
    expect(epoch.accepts(first)).toBe(false);
    expect(epoch.accepts(second)).toBe(true);
    epoch.next();
    expect(epoch.accepts(second)).toBe(false);
  });

  it("offers an exact empty type separately from all loaded types", () => {
    const graph: Graph = {
      nodes: [{ id: "", labels: [], properties: {} }],
      relationships: [
        { id: "", source: "", target: "", type: "", properties: {} },
      ],
    };
    const html = renderToStaticMarkup(
      <ExplorationPanel
        graph={graph}
        selection={{ kind: "node", id: "" }}
        onSelectionChange={() => {}}
        provenance="synthetic"
      />,
    );
    expect(html).toContain("(empty type)");
    expect(
      explore(
        graph,
        ask({
          source: "",
          target: "",
          kind: "connection",
          relationshipTypes: [""],
        }),
      ),
    ).toMatchObject({
      status: "complete",
      rows: [{ nodeId: "", distance: 0 }],
    });
  });
});
