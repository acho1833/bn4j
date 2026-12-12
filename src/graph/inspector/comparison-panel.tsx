"use client";

import { useEffect, useId, useMemo } from "react";
import type { Graph } from "../model";
import {
  type ComparisonResult,
  type ComparisonStatus,
  compareNodes,
  type PropertyPresence,
} from "./comparison";
import {
  type ComparisonPanelAction,
  type ComparisonPanelState,
  updateComparisonPanel,
} from "./comparison-panel-state";
import type { EntitySelection } from "./selection";

export interface ComparisonPanelProps {
  /** Validated merged loaded scope; do not pass a display-filtered projection. */
  readonly graph: Graph;
  readonly state: ComparisonPanelState;
  readonly onChange: (
    state: ComparisonPanelState,
    action: ComparisonPanelAction,
  ) => void;
  /** Same filtered result used by the table. Null removes comparison highlights. */
  readonly onEvidenceChange?: (evidence: ComparisonResult | null) => void;
  readonly onSelectionChange?: (selection: EntitySelection) => void;
  /** Caller restores its saved selections and camera; panel never writes view state. */
  readonly onRestore: () => void;
  /** Caller resolves an exact external target with a fallback if hidden/unmounted. */
  readonly onFocusRequest: (
    reason: "clear" | "evidence",
    target: EntitySelection | null,
  ) => void;
  /** Optional display projection membership; missing IDs remain selected and counted. */
  readonly visibleNodeIds?: ReadonlySet<string>;
  readonly visibleRelationshipIds?: ReadonlySet<string>;
}

const statusText: Record<ComparisonStatus, string> = {
  same: "Same",
  changed: "Different",
  "a-only": "A only · missing in B",
  "b-only": "B only · missing in A",
};
const presenceText = (presence: PropertyPresence) =>
  presence.kind === "missing" ? "Missing" : JSON.stringify(presence.value);
const encode = (id: string | null) => JSON.stringify(id);

export function ComparisonPanel({
  graph,
  state,
  onChange,
  onEvidenceChange,
  onSelectionChange,
  onRestore,
  onFocusRequest,
  visibleNodeIds,
  visibleRelationshipIds,
}: ComparisonPanelProps) {
  const headingId = useId();
  const evidence = useMemo(
    () =>
      state.aId === null || state.bId === null
        ? null
        : compareNodes(graph, state.aId, state.bId, state),
    [graph, state],
  );
  useEffect(() => {
    onEvidenceChange?.(evidence);
  }, [evidence, onEvidenceChange]);
  useEffect(
    () => () => {
      onEvidenceChange?.(null);
    },
    [onEvidenceChange],
  );
  const value = evidence?.status === "complete" ? evidence.value : null;
  const personIds = new Set(
    graph.nodes
      .filter((node) => node.labels.includes("Person"))
      .map((node) => node.id),
  );
  const sharedPeople =
    value?.neighbors.common.filter((row) => personIds.has(row.nodeId)).length ??
    0;
  const aPeople =
    sharedPeople +
    (value?.neighbors.aOnly.filter((row) => personIds.has(row.nodeId)).length ??
      0);
  const bPeople =
    sharedPeople +
    (value?.neighbors.bOnly.filter((row) => personIds.has(row.nodeId)).length ??
      0);
  const types = [
    ...new Set([
      ...graph.relationships.map((edge) => edge.type),
      ...(state.relationshipTypes ?? []),
    ]),
  ].sort();
  function dispatch(action: ComparisonPanelAction) {
    onChange(updateComparisonPanel(state, action), action);
    if (action.type === "clear") {
      onRestore();
      onFocusRequest("clear", null);
    }
  }
  function select(selection: EntitySelection) {
    onSelectionChange?.(selection);
    onFocusRequest("evidence", selection);
  }
  function picker(slot: "a" | "b") {
    const selected = slot === "a" ? state.aId : state.bId;
    const nodes = graph.nodes;
    return (
      <label>
        Node {slot.toUpperCase()}{" "}
        <select
          value={encode(selected)}
          onChange={(event) => {
            const node = nodes.find(
              (node) => encode(node.id) === event.target.value,
            );
            dispatch({ type: "pick", slot, id: node?.id ?? null });
          }}
        >
          <option value="null">Choose node</option>
          {selected !== null && !nodes.some((node) => node.id === selected) && (
            <option value={encode(selected)}>
              {JSON.stringify(selected)} · not loaded
            </option>
          )}
          {nodes.map((node) => (
            <option key={node.id} value={encode(node.id)}>
              {typeof node.properties.name === "string"
                ? node.properties.name
                : "Node"}{" "}
              · {JSON.stringify(node.id)}
            </option>
          ))}
        </select>
        {selected !== null &&
          visibleNodeIds &&
          !visibleNodeIds.has(selected) && (
            <span> Selected node hidden by display filter.</span>
          )}
      </label>
    );
  }
  return (
    <section aria-labelledby={headingId} className="comparison-panel">
      <h2 id={headingId}>Compare nodes</h2>
      <p>
        Property agreement and labels are separate from structural similarity.
        Absence applies only to this loaded scope; no database-wide absence is
        inferred.
      </p>
      {picker("a")} {picker("b")}
      <button type="button" onClick={() => dispatch({ type: "swap" })}>
        Swap A and B
      </button>
      <button type="button" onClick={() => dispatch({ type: "clear" })}>
        Clear comparison
      </button>
      <label>
        <input
          type="checkbox"
          checked={state.differencesOnly}
          onChange={(event) =>
            dispatch({ type: "differences", value: event.target.checked })
          }
        />{" "}
        Differences only (properties and labels)
      </label>
      <label>
        Direction{" "}
        <select
          value={state.direction}
          onChange={(event) => {
            const direction = event.target.value;
            if (
              direction === "outgoing" ||
              direction === "incoming" ||
              direction === "either"
            )
              dispatch({
                type: "options",
                options: {
                  direction,
                  relationshipTypes: state.relationshipTypes,
                },
              });
          }}
        >
          <option value="outgoing">Outgoing</option>
          <option value="incoming">Incoming</option>
          <option value="either">Either direction</option>
        </select>
      </label>
      <fieldset>
        <legend>Relationship types (exact names)</legend>
        <label>
          <input
            type="checkbox"
            checked={state.relationshipTypes === undefined}
            onChange={(event) =>
              dispatch({
                type: "options",
                options: {
                  direction: state.direction,
                  relationshipTypes: event.target.checked ? undefined : [],
                },
              })
            }
          />{" "}
          All types
        </label>
        {types.map((type) => (
          <label key={type}>
            <input
              type="checkbox"
              checked={
                state.relationshipTypes === undefined ||
                state.relationshipTypes.includes(type)
              }
              onChange={(event) => {
                const current = state.relationshipTypes ?? types;
                dispatch({
                  type: "options",
                  options: {
                    direction: state.direction,
                    relationshipTypes: event.target.checked
                      ? [...current, type]
                      : current.filter((item) => item !== type),
                  },
                });
              }}
            />
            {JSON.stringify(type)}
          </label>
        ))}
      </fieldset>
      <div role="status">
        {!evidence
          ? "Choose A and B in either order."
          : evidence.status === "missing-input"
            ? `Not loaded: ${evidence.nodeIds.map((id) => JSON.stringify(id)).join(", ")}`
            : evidence.status === "invalid-options"
              ? "Invalid comparison filters."
              : `Loaded scope · ${value?.direction} · ${state.relationshipTypes === undefined ? "all types" : JSON.stringify(value?.relationshipTypes)}`}
      </div>
      {value && (
        <>
          <p>
            Distinct Person neighbors: A {aPeople} · B {bPeople} · shared{" "}
            {sharedPeople}. People are counted once regardless of parallel
            records.
          </p>
          <table>
            <caption>Aligned labels</caption>
            <thead>
              <tr>
                <th scope="col">Label</th>
                <th scope="col">A</th>
                <th scope="col">B</th>
                <th scope="col">Agreement</th>
              </tr>
            </thead>
            <tbody>
              {value.labels
                .filter(
                  (row) => !state.differencesOnly || row.status !== "same",
                )
                .map((row) => (
                  <tr key={row.label}>
                    <th scope="row">{row.label}</th>
                    <td>{row.a ? "Present" : "Missing"}</td>
                    <td>{row.b ? "Present" : "Missing"}</td>
                    <td>{statusText[row.status]}</td>
                  </tr>
                ))}
            </tbody>
          </table>
          <table>
            <caption>
              Aligned properties · JSON preserves value types and explicit null
            </caption>
            <thead>
              <tr>
                <th scope="col">Property</th>
                <th scope="col">A</th>
                <th scope="col">B</th>
                <th scope="col">Agreement</th>
              </tr>
            </thead>
            <tbody>
              {value.properties
                .filter(
                  (row) => !state.differencesOnly || row.status !== "same",
                )
                .map((row) => (
                  <tr key={row.key}>
                    <th scope="row">{row.key}</th>
                    <td>
                      <code>{presenceText(row.a)}</code>
                    </td>
                    <td>
                      <code>{presenceText(row.b)}</code>
                    </td>
                    <td>{statusText[row.status]}</td>
                  </tr>
                ))}
            </tbody>
          </table>
          <p>
            A: {value.neighbors.aCount} distinct neighbors ·{" "}
            {value.neighbors.aRelationshipCount} relationship records. B:{" "}
            {value.neighbors.bCount} distinct neighbors ·{" "}
            {value.neighbors.bRelationshipCount} relationship records. Counts
            include all loaded node labels, not only Person.
          </p>
          {(
            [
              ["Shared", value.neighbors.common],
              ["A only", value.neighbors.aOnly],
              ["B only", value.neighbors.bOnly],
            ] as const
          ).map(([title, rows]) => (
            <table key={title}>
              <caption>
                {title} neighbors · {rows.length}
              </caption>
              <thead>
                <tr>
                  <th scope="col">Exact node ID</th>
                  <th scope="col">A relationship IDs</th>
                  <th scope="col">B relationship IDs</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.nodeId}>
                    <th scope="row">
                      <button
                        type="button"
                        onClick={() => select({ kind: "node", id: row.nodeId })}
                      >
                        {JSON.stringify(row.nodeId)}
                      </button>
                      {visibleNodeIds &&
                        !visibleNodeIds.has(row.nodeId) &&
                        " · hidden by display filter"}
                    </th>
                    {[row.aRelationshipIds, row.bRelationshipIds].map(
                      (ids, side) => (
                        <td key={side === 0 ? "a" : "b"}>
                          {ids.length === 0
                            ? "None in loaded scope"
                            : ids.map((id) => (
                                <span key={id}>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      select({ kind: "relationship", id })
                                    }
                                  >
                                    {JSON.stringify(id)}
                                  </button>
                                  {visibleRelationshipIds &&
                                    !visibleRelationshipIds.has(id) &&
                                    " · hidden by display filter"}
                                </span>
                              ))}
                        </td>
                      ),
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
        </>
      )}
    </section>
  );
}
