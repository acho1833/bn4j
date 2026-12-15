import { Effect } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { decodeGraph, type Graph } from "../model";
import { representativeQuery } from "../model/fixture";
import { compareNodes } from "./comparison";
import { ComparisonPanel } from "./comparison-panel";
import {
  type ComparisonPanelState,
  updateComparisonPanel,
} from "./comparison-panel-state";

const initial: ComparisonPanelState = {
  aId: null,
  bId: null,
  direction: "outgoing",
  relationshipTypes: ["KNOWS"],
  differencesOnly: false,
};
const sample = Effect.runSync(decodeGraph(representativeQuery));
const selected = { ...initial, aId: "001", bId: "1" };
const render = (
  state: ComparisonPanelState = selected,
  graph: Graph = sample,
  visibleNodeIds?: ReadonlySet<string>,
) =>
  renderToStaticMarkup(
    <ComparisonPanel
      graph={graph}
      state={state}
      onChange={() => {}}
      onRestore={() => {}}
      onFocusRequest={() => {}}
      visibleNodeIds={visibleNodeIds}
    />,
  );

describe("controlled comparison panel", () => {
  it("shares snapshot captions in both pickers while retaining exact option identities", () => {
    let reads = 0;
    const graph: Graph = {
      nodes: ["001", "1", "literal"].map((id) => ({
        id,
        labels: [],
        properties: {
          get name() {
            reads += 1;
            return id === "literal" ? "Ada (1 of 2)" : "Ada";
          },
        },
      })),
      relationships: [],
    };
    function pickers(snapshot: Graph) {
      const html = render(initial, snapshot);
      const options = [...html.matchAll(/<select[^>]*>(.*?)<\/select>/g)]
        .slice(0, 2)
        .map((match) => match[1]);
      expect(options).toHaveLength(2);
      return options;
    }
    for (const options of [pickers(graph), pickers(graph)]) {
      for (const html of options) {
        expect(html).toContain(
          'value="&quot;001&quot;">Ada (1 of 2) [1] · &quot;001&quot;</option>',
        );
        expect(html).toContain(
          'value="&quot;1&quot;">Ada (2 of 2) · &quot;1&quot;</option>',
        );
        expect(html).toContain(
          'value="&quot;literal&quot;">Ada (1 of 2) · &quot;literal&quot;</option>',
        );
      }
    }
    expect(reads).toBe(3);
    for (const html of pickers({
      nodes: [{ id: "001", labels: [], properties: { name: "Grace" } }],
      relationships: [],
    })) {
      expect(html).toContain(
        'value="&quot;001&quot;">Grace · &quot;001&quot;</option>',
      );
      expect(html).not.toContain("Ada");
    }
  });

  it("renders Ada/Grace labels, distinct counts and exact parallel KNOWS evidence", () => {
    const html = render();
    expect(html).toContain("Employee");
    expect(html).toContain("Person");
    expect(html).toContain("A: 1 distinct neighbors · 2 relationship records");
    expect(html).toContain("B: 0 distinct neighbors · 0 relationship records");
    expect(html).toContain("Shared neighbors · 0");
    expect(html).toContain("Distinct Person neighbors: A 1 · B 0 · shared 0");
    expect(html).toContain("A only neighbors · 1");
    expect(html).toContain("&quot;parallel&quot;</button>");
    expect(html).toContain("&quot;001&quot;</button>");
    expect(html).not.toContain("&quot;loop&quot;</button>");
    expect(html).toContain("Absence applies only to this loaded scope");
    expect(html).toContain("separate from structural similarity");
  });

  it("accepts B first, preserves exact identities and swaps without changing filters", () => {
    const bFirst = updateComparisonPanel(initial, {
      type: "pick",
      slot: "b",
      id: "1",
    });
    expect(bFirst.aId).toBeNull();
    const both = updateComparisonPanel(bFirst, {
      type: "pick",
      slot: "a",
      id: "001",
    });
    expect(both).toEqual(selected);
    const swapped = updateComparisonPanel(both, { type: "swap" });
    expect(swapped).toEqual({ ...selected, aId: "1", bId: "001" });
    expect(render(swapped)).toContain(
      "B: 1 distinct neighbors · 2 relationship records",
    );
    expect(updateComparisonPanel(swapped, { type: "swap" })).toEqual(both);
    expect(initial.aId).toBeNull();
  });

  it("differences only hides same properties and labels without hiding structural evidence", () => {
    const graph: Graph = {
      nodes: [
        {
          id: "001",
          labels: ["Person"],
          properties: { same: "shared", nil: null, typed: 1 },
        },
        {
          id: "1",
          labels: ["Person"],
          properties: { same: "shared", typed: "1" },
        },
      ],
      relationships: sample.relationships,
    };
    const html = render({ ...selected, differencesOnly: true }, graph);
    expect(html).not.toContain('scope="row">same</th>');
    expect(html).not.toContain('scope="row">Person</th>');
    expect(html).toContain("<code>null</code>");
    expect(html).toContain("<code>Missing</code>");
    expect(html).toContain("<code>1</code>");
    expect(html).toContain("<code>&quot;1&quot;</code>");
    expect(html).toContain("Different");
    expect(html).toContain("&quot;parallel&quot;</button>");
  });

  it("retains hidden selections and the same filtered evidence counts", () => {
    const hidden = render(selected, sample, new Set());
    expect(
      hidden.match(/Selected node hidden by display filter/g),
    ).toHaveLength(2);
    expect(hidden).toContain(
      "A: 1 distinct neighbors · 2 relationship records",
    );
    expect(hidden).toContain("&quot;parallel&quot;</button>");
    const evidence = compareNodes(sample, "001", "1", selected);
    expect(evidence.status).toBe("complete");
    if (evidence.status === "complete")
      expect(evidence.value.neighbors.aOnly[0].aRelationshipIds).toEqual([
        "001",
        "parallel",
      ]);
  });

  it("clears only comparison identities, leaving caller-owned view and filters intact", () => {
    const cleared = updateComparisonPanel(selected, { type: "clear" });
    expect(cleared).toEqual(initial);
    expect(
      renderToStaticMarkup(
        <ComparisonPanel
          graph={sample}
          state={cleared}
          onChange={() => {}}
          onRestore={() => {}}
          onFocusRequest={() => {}}
        />,
      ),
    ).toContain("Choose A and B in either order.");
    expect(selected.aId).toBe("001");
  });

  it("distinguishes no types, all types, incoming and the explicit SELF loop", () => {
    expect(render({ ...selected, relationshipTypes: [] })).toContain(
      "A: 0 distinct neighbors · 0 relationship records",
    );
    expect(render({ ...selected, relationshipTypes: undefined })).toContain(
      "A: 2 distinct neighbors · 3 relationship records",
    );
    expect(render({ ...selected, direction: "incoming" })).toContain(
      "B: 1 distinct neighbors · 2 relationship records",
    );
    const all = updateComparisonPanel(selected, {
      type: "options",
      options: { direction: "either" },
    });
    expect(all.relationshipTypes).toBeUndefined();
  });

  it("keeps empty IDs and type names distinct from unset controls and escapes payloads", () => {
    const graph: Graph = {
      nodes: [
        {
          id: "",
          labels: ["<script>"],
          properties: { name: "<img onerror=alert(1)>" },
        },
        { id: "null", labels: [], properties: {} },
      ],
      relationships: [
        { id: "<edge>", source: "", target: "null", type: "", properties: {} },
      ],
    };
    const state = {
      ...selected,
      aId: "",
      bId: "null",
      relationshipTypes: [""],
    };
    const html = render(state, graph);
    expect(html).toContain('value="&quot;&quot;" selected=""');
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&quot;&lt;edge&gt;&quot;</button>");
    expect(html).toContain("A: 1 distinct neighbors · 1 relationship records");
  });

  it("discloses an unloaded identity instead of comparing captions or silently clearing", () => {
    const html = render({ ...selected, bId: "unknown" });
    expect(html).toContain("not loaded");
    expect(html).toContain("Not loaded: &quot;unknown&quot;");
    expect(html).not.toContain("Aligned properties");
  });

  it("counts Person neighbors separately from other node labels and relationship records", () => {
    const graph: Graph = {
      nodes: [
        ...sample.nodes,
        { id: "org", labels: ["Organization"], properties: {} },
      ],
      relationships: [
        ...sample.relationships,
        {
          id: "org-edge",
          source: "001",
          target: "org",
          type: "KNOWS",
          properties: {},
        },
      ],
    };
    const html = render(selected, graph);
    expect(html).toContain("Distinct Person neighbors: A 1 · B 0 · shared 0");
    expect(html).toContain("A: 2 distinct neighbors · 3 relationship records");
  });
});
