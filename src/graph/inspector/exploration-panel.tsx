"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Direction } from "../analysis";
import type { Graph } from "../model";
import {
  type ExplorationAnswer,
  ExplorationEpoch,
  type ExplorationQuestion,
  type ExplorationRow,
} from "./exploration";
import { useExplorationScene } from "./exploration-context";
import type { EntitySelection } from "./selection";
import "./exploration.css";

export function ExplorationPanel({
  graph,
  selection,
  onSelectionChange,
  provenance,
}: {
  graph: Graph;
  selection: EntitySelection | null;
  onSelectionChange: (value: EntitySelection | null) => void;
  provenance: string;
}) {
  const scene = useExplorationScene();
  const [kind, setKind] = useState<ExplorationQuestion["kind"]>("exactly-two");
  const [direction, setDirection] = useState<Direction>("outgoing");
  const [type, setType] = useState<string | undefined>();
  const [target, setTarget] = useState<string | undefined>();
  const [exhaustive, setExhaustive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<{
    graph: Graph;
    question: ExplorationQuestion;
    answer: ExplorationAnswer;
  } | null>(null);
  const [row, setRow] = useState<ExplorationRow | null>(null);
  const [page, setPage] = useState(0);
  const [detailLimit, setDetailLimit] = useState(20);
  const worker = useRef<Worker | null>(null);
  const epoch = useRef(new ExplorationEpoch());
  const original = useRef<EntitySelection | null>(null);
  const hasOriginal = useRef(false);
  const currentGraph = useRef(graph);
  currentGraph.current = graph;
  const resultIsCurrent = result?.graph === graph;
  const source = selection?.kind === "node" ? selection.id : undefined;
  const name = (id: string, snapshot = graph) => {
    const value = snapshot.nodes.find((node) => node.id === id)?.properties
      .name;
    return `${typeof value === "string" ? value : "Node"} · ${JSON.stringify(id)}`;
  };
  function stop() {
    epoch.current.next();
    worker.current?.terminate();
    worker.current = null;
    setBusy(false);
  }
  useEffect(() => {
    // A snapshot change invalidates both running answers and scene evidence.
    currentGraph.current = graph;
    epoch.current.next();
    worker.current?.terminate();
    worker.current = null;
    setBusy(false);
    hasOriginal.current = false;
    original.current = null;
    setRow(null);
    return () => {
      epoch.current.next();
      worker.current?.terminate();
    };
  }, [graph]);
  function run() {
    if (source === undefined) return;
    stop();
    const token = epoch.current.next();
    const question: ExplorationQuestion = {
      source,
      target: target ?? source,
      kind,
      direction,
      relationshipTypes: type === undefined ? undefined : [type],
      exhaustive,
    };
    setMessage("");
    setBusy(true);
    try {
      const instance = new Worker(
        new URL("./exploration.worker.ts", import.meta.url),
        { type: "module" },
      );
      worker.current = instance;
      instance.onmessage = (
        event: MessageEvent<
          { ok: true; answer: ExplorationAnswer } | { ok: false }
        >,
      ) => {
        if (!epoch.current.accepts(token) || currentGraph.current !== graph)
          return;
        stop();
        if (!event.data.ok) {
          setMessage(
            "Analysis failed. Previous work is preserved; retry when ready.",
          );
          return;
        }
        if (event.data.answer.status !== "complete") {
          setMessage(
            `${event.data.answer.status} · ${event.data.answer.inspectedEdges} adjacency records inspected. ${event.data.answer.note} Previous work is preserved.`,
          );
          return;
        }
        setResult({ graph, question, answer: event.data.answer });
        setRow(null);
        setPage(0);
        scene?.setHighlight(null);
      };
      instance.onerror = () => {
        if (!epoch.current.accepts(token)) return;
        stop();
        setMessage(
          "Analysis worker unavailable. Previous work is preserved; retry when ready.",
        );
      };
      // Transfer topology only. Property values never enter the analysis worker.
      instance.postMessage({
        graph: {
          nodes: graph.nodes.map(({ id }) => ({
            id,
            labels: [],
            properties: {},
          })),
          relationships: graph.relationships.map(
            ({ id, source, target, type }) => ({
              id,
              source,
              target,
              type,
              properties: {},
            }),
          ),
        },
        question,
      });
    } catch {
      stop();
      setMessage(
        "Analysis worker unavailable. Previous work is preserved; retry when ready.",
      );
    }
  }
  function inspect(value: ExplorationRow) {
    if (!resultIsCurrent || !result) return;
    if (!hasOriginal.current) {
      original.current = selection;
      hasOriginal.current = true;
    }
    setRow(value);
    setDetailLimit(20);
    onSelectionChange({ kind: "node", id: value.nodeId });
  }
  function restore() {
    scene?.setHighlight(null);
    scene?.restoreCamera();
    if (hasOriginal.current) onSelectionChange(original.current);
    hasOriginal.current = false;
    setRow(null);
  }
  const edges =
    row?.path?.relationshipIds ??
    row?.similarity?.sharedNeighbors.flatMap((item) => [
      ...item.sourceRelationshipIds,
      ...item.candidateRelationshipIds,
    ]) ??
    [];
  const distinctEdges = [...new Set(edges)];
  const setHighlight = scene?.setHighlight;
  useEffect(() => {
    if (!row || !resultIsCurrent || !result) {
      setHighlight?.(null);
      return;
    }
    const ids = [
      ...new Set(
        row.path?.relationshipIds ??
          row.similarity?.sharedNeighbors.flatMap((item) => [
            ...item.sourceRelationshipIds,
            ...item.candidateRelationshipIds,
          ]) ??
          [],
      ),
    ].slice(0, detailLimit);
    const highlighted = new Set([result.question.source, row.nodeId]);
    const idSet = new Set(ids);
    for (const edge of graph.relationships)
      if (idSet.has(edge.id)) {
        highlighted.add(edge.source);
        highlighted.add(edge.target);
      }
    setHighlight?.({ graph, nodeIds: [...highlighted], relationshipIds: ids });
  }, [graph, row, result, resultIsCurrent, detailLimit, setHighlight]);
  return (
    <section className="exploration" aria-label="Explore loaded connections">
      <h3>Explore loaded connections</h3>
      <p>
        {provenance} · {graph.nodes.length} nodes · {graph.relationships.length}{" "}
        relationships. Analysis uses only these loaded records; database
        completeness and missing records are unknown. No database request or
        write.
      </p>
      <p>
        {source === undefined
          ? "Select a node to ask a question."
          : `Question source: ${name(source)}`}
      </p>
      <div className="exploration-controls">
        <label>
          Question
          <select
            value={kind}
            onChange={(event) =>
              setKind(event.target.value as ExplorationQuestion["kind"])
            }
          >
            <option value="exactly-two">
              Friends of friends · exactly two hops
            </option>
            <option value="within-two">
              Friends of friends · within two hops
            </option>
            <option value="connection">Shortest connection</option>
            <option value="similar">Similar nodes · shared neighbors</option>
          </select>
        </label>
        <label>
          Direction
          <select
            value={direction}
            onChange={(event) => setDirection(event.target.value as Direction)}
          >
            <option value="outgoing">Follow outgoing arrows</option>
            <option value="incoming">Follow incoming arrows backwards</option>
            <option value="either">Either direction</option>
          </select>
        </label>
        <label>
          Relationship type
          <select
            value={type === undefined ? "" : JSON.stringify([type])}
            onChange={(event) =>
              setType(
                event.target.value === ""
                  ? undefined
                  : (JSON.parse(event.target.value) as [string])[0],
              )
            }
          >
            <option value="">All loaded types</option>
            {[...new Set(graph.relationships.map((edge) => edge.type))]
              .sort()
              .map((value) => (
                <option key={value} value={JSON.stringify([value])}>
                  {value || "(empty type)"}
                </option>
              ))}
          </select>
        </label>
        {kind === "connection" && (
          <label>
            Connect to
            <select
              value={target === undefined ? "" : JSON.stringify([target])}
              onChange={(event) =>
                setTarget((JSON.parse(event.target.value) as [string])[0])
              }
            >
              <option value="" disabled>
                Choose a loaded node
              </option>
              {graph.nodes.map((node) => (
                <option key={node.id} value={JSON.stringify([node.id])}>
                  {name(node.id)}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="exploration-budget">
          <input
            type="checkbox"
            checked={exhaustive}
            onChange={(event) => setExhaustive(event.target.checked)}
          />
          Full search budget (may take longer)
        </label>
        <Button
          disabled={
            source === undefined ||
            (kind === "connection" &&
              (target === undefined ||
                !graph.nodes.some((node) => node.id === target)))
          }
          onClick={run}
        >
          {busy ? "Replace running question" : "Explore"}
        </Button>
        {busy && (
          <Button
            variant="outline"
            onClick={() => {
              stop();
              setMessage("Cancelled. Previous work is preserved.");
            }}
          >
            Cancel analysis
          </Button>
        )}
        <Button
          variant="outline"
          disabled={!hasOriginal.current}
          onClick={restore}
        >
          Restore original camera and selection
        </Button>
      </div>
      <p role="status">
        {busy
          ? "Analysing in a worker. Previous results remain available."
          : message}
      </p>
      {result && (
        <div className="exploration-results">
          <h4>Results for {name(result.question.source, result.graph)}</h4>
          {result.question.kind === "connection" && (
            <p>
              Connection target: {name(result.question.target, result.graph)}
            </p>
          )}
          <p>
            {result.question.kind} · {result.question.direction} · type{" "}
            {result.question.relationshipTypes
              ?.map((value) => JSON.stringify(value))
              .join(", ") ?? "all"}{" "}
            ·{" "}
            {result.question.exhaustive
              ? "full"
              : "1,000,000 adjacency records"}{" "}
            budget
          </p>
          {!resultIsCurrent && (
            <p role="alert">
              Previous loaded snapshot. Results preserved for reference; rerun
              before highlighting evidence.
            </p>
          )}
          <p>
            {result.answer.status} · {result.answer.inspectedEdges} adjacency
            records inspected. {result.answer.note}
          </p>
          <p>
            {result.answer.rows.length} distinct results; displaying{" "}
            {Math.min(page * 25 + 1, result.answer.rows.length)}–
            {Math.min((page + 1) * 25, result.answer.rows.length)}. All results
            retained.
          </p>
          <ol start={page * 25 + 1}>
            {result.answer.rows
              .slice(page * 25, (page + 1) * 25)
              .map((value) => (
                <li key={value.nodeId}>
                  <Button
                    variant="ghost"
                    disabled={!resultIsCurrent}
                    aria-pressed={row === value}
                    onClick={() => inspect(value)}
                  >
                    {name(value.nodeId, result.graph)} ·{" "}
                    {value.similarity
                      ? `score ${value.similarity.score.toFixed(4)} (${value.similarity.intersectionCount}/${value.similarity.unionCount})`
                      : `${value.distance} hop(s)`}
                  </Button>
                </li>
              ))}
          </ol>
          <div className="exploration-controls">
            <Button
              variant="outline"
              disabled={page === 0}
              onClick={() => setPage(page - 1)}
            >
              Previous results
            </Button>
            <Button
              variant="outline"
              disabled={(page + 1) * 25 >= result.answer.rows.length}
              onClick={() => setPage(page + 1)}
            >
              Next results
            </Button>
          </div>
          {row && resultIsCurrent && (
            <div className="exploration-evidence">
              <h4>Exact evidence · {name(row.nodeId)}</h4>
              {row.path && (
                <p>
                  Traversal order (
                  {Math.min(detailLimit + 1, row.path.nodeIds.length)} of{" "}
                  {row.path.nodeIds.length} nodes):{" "}
                  {row.path.nodeIds
                    .slice(0, detailLimit + 1)
                    .map((id) => name(id))
                    .join(" → ")}
                  . Arrows below show stored direction, which can oppose
                  traversal.{" "}
                  {row.intermediaryCount !== undefined &&
                    `${row.intermediaryCount} distinct intermediary node(s); one supporting path shown.`}
                </p>
              )}
              {row.similarity && (
                <>
                  <p>
                    Shared / union: {row.similarity.intersectionCount}/
                    {row.similarity.unionCount}. Candidate has{" "}
                    {row.similarity.candidateNeighborCount} distinct neighbors.
                    This score is not evidence of a direct connection.
                  </p>
                  <details>
                    <summary>
                      {row.similarity.sharedNeighbors.length} shared neighbors ·
                      showing up to {detailLimit} identities and supporting
                      edges
                    </summary>
                    {row.similarity.sharedNeighbors
                      .slice(0, detailLimit)
                      .map((item) => (
                        <p key={item.nodeId}>
                          {name(item.nodeId)} ·{" "}
                          {item.sourceRelationshipIds.length} source edges{" "}
                          {JSON.stringify(
                            item.sourceRelationshipIds.slice(0, detailLimit),
                          )}{" "}
                          · {item.candidateRelationshipIds.length} candidate
                          edges{" "}
                          {JSON.stringify(
                            item.candidateRelationshipIds.slice(0, detailLimit),
                          )}
                        </p>
                      ))}
                  </details>
                </>
              )}
              <p>
                Highlighted evidence only; graph positions unchanged. Parallel
                records keep their exact IDs. Edge properties below are loaded
                values, without inferred dates or relationships.
              </p>
              <p>
                {distinctEdges.length} distinct supporting relationships;
                displaying and highlighting up to {detailLimit}. All evidence
                retained; show more to reveal omitted detail, or reduce detail
                again.
              </p>
              <ul>
                {distinctEdges.slice(0, detailLimit).map((id) => {
                  const edge = graph.relationships.find(
                    (item) => item.id === id,
                  );
                  return (
                    <li key={id}>
                      {edge ? (
                        <>
                          <Button
                            variant="link"
                            onClick={() =>
                              onSelectionChange({ kind: "relationship", id })
                            }
                          >
                            {JSON.stringify(id)} · {edge.type}
                          </Button>
                          <p>
                            {name(edge.source)} → {name(edge.target)}
                          </p>
                          <pre>{JSON.stringify(edge.properties, null, 2)}</pre>
                        </>
                      ) : (
                        `Missing loaded relationship ${JSON.stringify(id)}`
                      )}
                    </li>
                  );
                })}
              </ul>
              {Math.max(
                distinctEdges.length,
                row.similarity?.sharedNeighbors.length ?? 0,
              ) > detailLimit && (
                <Button
                  variant="outline"
                  onClick={() => setDetailLimit(detailLimit + 20)}
                >
                  Show 20 more evidence records
                </Button>
              )}
              {detailLimit > 20 && (
                <Button variant="outline" onClick={() => setDetailLimit(20)}>
                  Reduce evidence detail
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
