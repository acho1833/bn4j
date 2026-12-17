"use client";

import { useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { nodeCaption } from "../inspector/caption";
import type { EntitySelection } from "../inspector/selection";
import type { Graph } from "../model";
import type { LoadedProjection, ProjectionFilter } from "../model/projection";
import { TimeControls } from "../time/controls";
import type {
  TimeControlsAction,
  TimeControlsState,
} from "../time/controls-state";
import type { TimeModel } from "../time/model";
import { type EvidenceMetric, evidenceRows } from "./state";
import "./panel.css";

export function EvidencePanel({
  graph,
  projection,
  filter,
  onFilterChange,
  selection,
  onSelectionChange,
  timeState,
  time,
  onTimeChange,
  timeKey,
}: {
  graph: Graph;
  projection: LoadedProjection<string>;
  filter: ProjectionFilter;
  onFilterChange: (filter: ProjectionFilter) => void;
  selection: EntitySelection | null;
  onSelectionChange: (selection: EntitySelection) => void;
  timeState?: TimeControlsState;
  time?: TimeModel | null;
  onTimeChange?: (action: TimeControlsAction) => void;
  timeKey?: number;
}) {
  const [metric, setMetric] = useState<EvidenceMetric>("records");
  const details = useRef<HTMLDetailsElement>(null);
  const table = useRef<HTMLElement>(null);
  const tableId = useId();
  const rows = useMemo(
    () => evidenceRows(projection.relationships, metric),
    [projection.relationships, metric],
  );
  const loops = useMemo(
    () => evidenceRows(projection.relationships, "loops").length,
    [projection.relationships],
  );
  const loadedLoops = useMemo(
    () => evidenceRows(graph.relationships, "loops").length,
    [graph.relationships],
  );
  // Index values keep empty opaque IDs and literal type strings selectable.
  const sources = graph.nodes;
  const types = useMemo(
    () => [...new Set(graph.relationships.map((record) => record.type))].sort(),
    [graph.relationships],
  );
  const sourceOptions = useMemo(
    () =>
      sources.map((node, index) => (
        <option key={node.id} value={index}>
          {nodeCaption(graph, node.id)} · {JSON.stringify(node.id)}
        </option>
      )),
    [graph, sources],
  );
  const rowElements = useMemo(
    () =>
      rows.map((record) => (
        <tr
          key={record.id}
          className={
            selection?.kind === "relationship" && selection.id === record.id
              ? "selected"
              : undefined
          }
        >
          <td>
            <Button
              variant="link"
              aria-pressed={
                selection?.kind === "relationship" && selection.id === record.id
              }
              onClick={() =>
                onSelectionChange({
                  kind: "relationship",
                  id: record.id,
                })
              }
            >
              {JSON.stringify(record.id)}
            </Button>
          </td>
          <td>
            {JSON.stringify(record.source)} → {JSON.stringify(record.target)}
          </td>
          <td>
            {record.type}
            {record.source === record.target ? " · loop" : ""}
          </td>
          <td>
            <code>{JSON.stringify(record.properties)}</code>
          </td>
        </tr>
      )),
    [rows, selection?.kind, selection?.id, onSelectionChange],
  );
  function reveal(next: EvidenceMetric) {
    setMetric(next);
    if (details.current) details.current.open = true;
    table.current?.focus({ preventScroll: true });
    if (details.current && table.current) {
      const viewportTop =
        details.current.getBoundingClientRect().top + details.current.clientTop;
      const bounds = table.current.getBoundingClientRect();
      if (
        bounds.top < viewportTop ||
        bounds.bottom > viewportTop + details.current.clientHeight
      ) {
        // Reveal focus inside this scroller without moving the page or canvas.
        // Direct scrolling is immediate, including with reduced motion enabled.
        details.current.scrollTop += bounds.top - viewportTop - 4;
      }
    }
  }
  return (
    <div className="evidence-panel">
      <section
        className="evidence-counts"
        aria-label="Visible versus loaded evidence"
      >
        <span>
          {projection.counts.visible.nodes} / {projection.counts.loaded.nodes}{" "}
          nodes
        </span>
        <Button
          variant="link"
          aria-controls={tableId}
          onClick={() => reveal("records")}
        >
          {projection.counts.visible.relationshipRecords} /{" "}
          {projection.counts.loaded.relationshipRecords} relationship records
        </Button>
        <Button
          variant="link"
          aria-controls={tableId}
          onClick={() => reveal("targets")}
        >
          {projection.counts.visible.distinctTargets} /{" "}
          {projection.counts.loaded.distinctTargets} distinct targets
        </Button>
        <Button
          variant="link"
          aria-controls={tableId}
          onClick={() => reveal("loops")}
        >
          {loops} / {loadedLoops} loops
        </Button>
        <span>visible / loaded</span>
      </section>
      {projection.selection.state === "filtered-out" && (
        <p role="status">
          Selected {projection.selection.selection.kind}{" "}
          {JSON.stringify(projection.selection.selection.id)} is hidden by local
          filters.{" "}
          {time?.range
            ? "Clear time range and, if needed, local filters to reveal it"
            : "Clear filters to reveal it"}
          ; selection is retained.
        </p>
      )}
      <details ref={details}>
        <summary>Evidence · filter loaded records</summary>
        <div className="query-actions">
          <label>
            Source
            <select
              value={
                filter.sourceId === undefined
                  ? ""
                  : String(
                      sources.findIndex((node) => node.id === filter.sourceId),
                    )
              }
              onChange={(event) =>
                onFilterChange({
                  ...filter,
                  sourceId:
                    event.target.value === ""
                      ? undefined
                      : sources[Number(event.target.value)]?.id,
                })
              }
            >
              <option value="">All loaded sources</option>
              {filter.sourceId !== undefined &&
                !sources.some((node) => node.id === filter.sourceId) && (
                  <option value="-1">
                    Unavailable source · {JSON.stringify(filter.sourceId)}
                  </option>
                )}
              {sourceOptions}
            </select>
          </label>
          <label>
            Direction
            <select
              value={filter.direction ?? "outgoing"}
              disabled={filter.sourceId === undefined}
              onChange={(event) => {
                const direction = event.target.value;
                if (
                  direction === "outgoing" ||
                  direction === "incoming" ||
                  direction === "both"
                )
                  onFilterChange({ ...filter, direction });
              }}
            >
              <option value="outgoing">Outgoing</option>
              <option value="incoming">Incoming</option>
              <option value="both">Both</option>
            </select>
          </label>
          <label>
            Relationship type
            <select
              value={
                filter.relationshipType === undefined
                  ? ""
                  : String(types.indexOf(filter.relationshipType))
              }
              onChange={(event) =>
                onFilterChange({
                  ...filter,
                  relationshipType:
                    event.target.value === ""
                      ? undefined
                      : types[Number(event.target.value)],
                })
              }
            >
              <option value="">All loaded types</option>
              {filter.relationshipType !== undefined &&
                !types.includes(filter.relationshipType) && (
                  <option value="-1">
                    Unavailable type · {JSON.stringify(filter.relationshipType)}
                  </option>
                )}
              {types.map((type, index) => (
                <option key={type} value={index}>
                  {JSON.stringify(type)}
                </option>
              ))}
            </select>
          </label>
          <Button variant="outline" onClick={() => onFilterChange({})}>
            Clear local filters
          </Button>
        </div>
        {timeState && onTimeChange && (
          <TimeControls
            key={timeKey}
            graph={graph}
            state={timeState}
            time={time ?? null}
            onChange={onTimeChange}
          />
        )}
        <p>
          Loaded snapshot only · {projection.scope}. Local filters never fetch.
          Database completeness is not inferred; retained pages may be partial.
          Targets are distinct original directed target IDs, including the
          source on incoming records and loops. Loops are also relationship
          records.
        </p>
        <section
          id={tableId}
          ref={table}
          tabIndex={-1}
          className="evidence-table"
          aria-label="Contributing relationship records"
        >
          <table>
            <caption>
              {rows.length} evidence rows ·{" "}
              {metric === "targets"
                ? "All records contributing to distinct targets"
                : metric === "loops"
                  ? "Loop records"
                  : "Relationship records"}
              . One row per exact relationship ID; repeated query rows are not
              additional records.
            </caption>
            <thead>
              <tr>
                <th>Record</th>
                <th>Source → target</th>
                <th>Type</th>
                <th>Stored properties</th>
              </tr>
            </thead>
            <tbody>{rowElements}</tbody>
          </table>
          {!rows.length && <p>No contributing records in this view.</p>}
        </section>
        <p>
          Properties are stored values, with no inferred time precision or
          relationship duration. Numeric years are shown without digit grouping.
        </p>
      </details>
    </div>
  );
}
