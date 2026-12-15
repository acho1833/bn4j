"use client";

import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Graph } from "../model";
import { type CatalogClient, createCatalogController } from "./controller";
import { type CatalogRequest, loadedCatalog } from "./model";

export interface CatalogPanelProps {
  graph: Graph;
  /** Identity must change when database, connection or offline/live mode changes. */
  source: string;
  online: boolean;
  client: CatalogClient;
  onChooseType: (type: string) => void;
}

/** Narrow integration: choosing a name only edits the caller's expansion draft. */
export function CatalogPanel({
  graph,
  source,
  online,
  client,
  onChooseType,
}: CatalogPanelProps) {
  const [controller] = useState(() => createCatalogController(client));
  const [state, setState] = useState(controller.getState);
  const [kind, setKind] = useState<CatalogRequest["kind"]>("relationshipTypes");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(25);
  const heading = useId();
  const loaded = loadedCatalog(graph);
  useEffect(() => {
    controller.setSource(source);
    setState(controller.getState());
    return () => controller.cancel();
  }, [controller, source]);
  const visible = state.source === source ? state : null;
  const page = visible?.page;
  return (
    <details className="read-controls">
      <summary>Database catalog · discover names</summary>
      <section aria-labelledby={heading}>
        <h3 id={heading}>Loaded result</h3>
        <p>Labels: {loaded.labels.join(", ") || "none loaded"}</p>
        <p>
          Relationship types:{" "}
          {loaded.relationshipTypes.join(", ") || "none loaded"}
        </p>
        <p>These names describe only retained records.</p>
        <h3>Database metadata</h3>
        <p>
          On demand · database neo4j · token names only · at most 100 names per
          read · 4 second query timeout. No graph scan or graph totals. A
          catalog entry does not guarantee a match on the selected node. Unused
          tokens can remain in the catalog.
        </p>
        <div className="query-actions">
          <label>
            Names{" "}
            <select
              value={kind}
              onChange={(event) =>
                setKind(event.target.value as CatalogRequest["kind"])
              }
            >
              <option value="relationshipTypes">Relationship types</option>
              <option value="labels">Labels</option>
              <option value="propertyKeys">Property keys</option>
            </select>
          </label>
          <label>
            Contains{" "}
            <input
              value={search}
              maxLength={256}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <label>
            Maximum names{" "}
            <input
              type="number"
              min={1}
              max={100}
              value={limit}
              onChange={(event) => setLimit(Number(event.target.value))}
            />
          </label>
          <Button
            variant="outline"
            disabled={
              !online ||
              !Number.isInteger(limit) ||
              limit < 1 ||
              limit > 100 ||
              visible?.status === "loading"
            }
            onClick={async () => {
              controller.setSource(source);
              const pending = controller.search({ kind, search, limit });
              setState(controller.getState());
              await pending;
              setState(controller.getState());
            }}
          >
            Search database metadata
          </Button>
        </div>
        <p role="status">
          {!online
            ? "Metadata unavailable offline. Manual relationship type input remains available."
            : visible?.status === "loading"
              ? "Reading metadata. Active graph retained."
              : visible?.status === "unavailable"
                ? "Metadata unavailable. No conclusion about database contents; use manual input."
                : !page
                  ? "Not fetched. Search explicitly to discover database names."
                  : `${page.kind} · contains ${JSON.stringify(page.search)} · fetched ${page.fetchedAt} · ${page.entries.length} names · limit ${page.limit}${page.hasMore ? " · more names available; narrow search" : " · end of this metadata search"}`}
        </p>
        {page && (
          <ul>
            {page.entries.map((name) => (
              <li key={name}>
                {page.kind === "relationshipTypes" ? (
                  <Button variant="outline" onClick={() => onChooseType(name)}>
                    Use type {name}
                  </Button>
                ) : (
                  name
                )}
              </li>
            ))}
          </ul>
        )}
        {page && !page.entries.length && (
          <p>
            No catalog names matched this search. This does not establish
            absence of relationships on a node.
          </p>
        )}
        <p>
          Choosing a type edits the request only. Review source, direction and
          page limit, then explicitly expand in the expansion controls.
        </p>
      </section>
    </details>
  );
}
