"use client";

import {
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { EvidenceGraphContext } from "../evidence/context";
import { EvidencePanel } from "../evidence/panel";
import { loadedEvidence, loadedTimeEvidence } from "../evidence/state";
import type { Graph } from "../model";
import type { ProjectionFilter } from "../model/projection";
import {
  emptyTimeControls,
  type TimeControlsAction,
  type TimeControlsState,
  updateTimeControls,
} from "../time/controls-state";
import { nodeCaption } from "./caption";
import { compareNodes } from "./comparison";
import { ComparisonPanel } from "./comparison-panel";
import {
  type ComparisonPanelState,
  updateComparisonPanel,
} from "./comparison-panel-state";
import {
  type ComparisonView,
  ComparisonWorkspaceContext,
  comparisonHighlights,
} from "./comparison-workspace";
import { ExplorationProvider } from "./exploration-context";
import { ExplorationExampleWorkspace } from "./exploration-example-workspace";
import { ExplorationPanel } from "./exploration-panel";
import { type EntitySelection, resolveSelection } from "./selection";

export interface GraphWorkspaceProps {
  graph: Graph;
  /** Full loaded scope when graph is a display-filtered projection. */
  loadedGraph?: Graph;
  selection: EntitySelection | null;
  onSelectionChange: (selection: EntitySelection | null) => void;
  /** Renderer integration point. Selection stays owned by the caller. */
  children?: ReactNode;
  provenance?: string;
  offerExample?: boolean;
  idPrefix?: string;
  theme?: "light" | "dark";
  /** Optional session-owned local projection; omission preserves local state. */
  filter?: ProjectionFilter;
  onFilterChange?: (filter: ProjectionFilter) => void;
}

export function GraphWorkspace({
  graph,
  loadedGraph = graph,
  selection,
  onSelectionChange,
  children,
  provenance = "Sample data · no database connection",
  offerExample = true,
  idPrefix = "",
  theme = "dark",
  filter: controlledFilter,
  onFilterChange,
}: GraphWorkspaceProps) {
  const [localFilter, setLocalFilter] = useState<ProjectionFilter>({});
  const filter = controlledFilter ?? localFilter;
  const [storedTimeSession, setTimeSession] = useState({
    graph,
    loadedGraph,
    provenance,
    generation: 0,
    state: emptyTimeControls,
  });
  let timeSession = storedTimeSession;
  // Adjust this component's state during render so a replacement snapshot never
  // renders old membership. Queued handlers must still own this exact session.
  if (
    timeSession.graph !== graph ||
    timeSession.loadedGraph !== loadedGraph ||
    timeSession.provenance !== provenance
  ) {
    timeSession = {
      graph,
      loadedGraph,
      provenance,
      generation: timeSession.generation + 1,
      state: emptyTimeControls,
    };
    setTimeSession(timeSession);
  }
  const timeState: TimeControlsState = timeSession.state;
  function changeTime(action: TimeControlsAction) {
    setTimeSession((current) =>
      current === timeSession
        ? { ...current, state: updateTimeControls(current.state, action) }
        : current,
    );
  }
  function setFilter(next: ProjectionFilter) {
    if (controlledFilter === undefined) setLocalFilter(next);
    onFilterChange?.(next);
  }
  const timeEvidence = useMemo(
    () =>
      timeState.field === null
        ? null
        : loadedTimeEvidence(
            graph,
            provenance,
            filter,
            {
              field: timeState.field,
              granularity: timeState.granularity,
              range: timeState.range,
            },
            selection ?? undefined,
          ),
    [
      graph,
      provenance,
      filter,
      timeState.field,
      timeState.granularity,
      timeState.range,
      selection,
    ],
  );
  const membership = useMemo(
    () =>
      timeEvidence?.kind === "ready"
        ? timeEvidence.projection
        : loadedEvidence(graph, provenance, filter),
    [timeEvidence, graph, provenance, filter],
  );
  const selected = resolveSelection(graph, selection);
  const visibleSelection =
    selection?.kind === "node"
      ? membership.nodes.some((node) => node.id === selection.id)
      : membership.relationships.some((record) => record.id === selection?.id);
  const projection =
    timeEvidence?.kind === "ready"
      ? timeEvidence.projection
      : {
          ...membership,
          selection: !selection
            ? { state: "none" as const }
            : !selected
              ? { state: "missing" as const, selection }
              : {
                  state: visibleSelection
                    ? ("visible" as const)
                    : ("filtered-out" as const),
                  selection,
                  entity: selected.entity,
                },
        };
  const visibleGraph = useMemo<Graph>(
    () => ({
      nodes: membership.nodes,
      relationships: membership.relationships,
    }),
    [membership],
  );
  const [comparison, setComparison] = useState<ComparisonPanelState>({
    aId: null,
    bId: null,
    direction: "outgoing",
    differencesOnly: false,
  });
  const saved = useRef<{
    selection: EntitySelection | null;
    focus: HTMLElement | null;
    collapsedKey: string | null;
  } | null>(null);
  const view = useRef<ComparisonView | null>(null);
  const registerView = useCallback((adapter: ComparisonView) => {
    view.current = adapter;
    return () => {
      if (view.current === adapter) view.current = null;
    };
  }, []);
  const evidence = useMemo(
    () =>
      comparison.aId === null || comparison.bId === null
        ? null
        : compareNodes(loadedGraph, comparison.aId, comparison.bId, comparison),
    [loadedGraph, comparison],
  );
  const highlights = comparisonHighlights(evidence);
  function captureComparison() {
    if (saved.current) return;
    saved.current = {
      selection,
      collapsedKey,
      focus:
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null,
    };
    view.current?.capture();
  }
  function pick(slot: "a" | "b", id: string) {
    captureComparison();
    setComparison((current) =>
      updateComparisonPanel(current, { type: "pick", slot, id }),
    );
  }
  function focusEntity(target: EntitySelection | null) {
    const buttons = Array.from(
      list.current?.querySelectorAll<HTMLButtonElement>(
        "button[data-entity-id]",
      ) ?? [],
    );
    const button =
      buttons.find(
        (button) =>
          button.dataset.kind === target?.kind &&
          button.dataset.entityId === target?.id,
      ) ?? buttons[0];
    (button ?? list.current)?.focus({ preventScroll: true });
  }
  const [collapsedKey, setCollapsedKey] = useState<string | null>(null);
  const selectionKey = selection
    ? JSON.stringify([selection.kind, selection.id])
    : null;
  const expanded = collapsedKey !== selectionKey;
  const list = useRef<HTMLDivElement | null>(null);
  const listDescriptionId = useId();
  const closeButton = useRef<HTMLButtonElement | null>(null);
  const [revealRequest, setRevealRequest] = useState(0);
  useLayoutEffect(() => {
    if (!revealRequest) return;
    closeButton.current?.focus({ preventScroll: true });
    const heading = closeButton.current?.closest(".panel-heading");
    const bounds = heading?.getBoundingClientRect();
    if (bounds && (bounds.top < 0 || bounds.bottom > window.innerHeight)) {
      heading?.scrollIntoView({ block: "start", inline: "nearest" });
    }
  }, [revealRequest]);
  const resolved = resolveSelection(loadedGraph, selection);
  const entries = [
    ...visibleGraph.nodes.map((entity) => ({ kind: "node" as const, entity })),
    ...visibleGraph.relationships.map((entity) => ({
      kind: "relationship" as const,
      entity,
    })),
  ];

  function nodeName(id: string) {
    return nodeCaption(loadedGraph, id);
  }

  function close() {
    setCollapsedKey(selectionKey);
    const buttons = Array.from(
      list.current?.querySelectorAll<HTMLButtonElement>(
        "button[data-entity-id]",
      ) ?? [],
    );
    const target =
      buttons.find(
        (button) =>
          button.dataset.kind === selection?.kind &&
          button.dataset.entityId === selection?.id,
      ) ?? buttons[0];
    target?.focus();
  }

  function navigate(event: KeyboardEvent<HTMLButtonElement>) {
    const buttons = Array.from(
      list.current?.querySelectorAll<HTMLButtonElement>(
        "button[data-entity-id]",
      ) ?? [],
    );
    const index = buttons.indexOf(event.currentTarget);
    if (index < 0) return;
    let next: number;
    if (event.key === "ArrowDown") next = (index + 1) % buttons.length;
    else if (event.key === "ArrowUp")
      next = (index - 1 + buttons.length) % buttons.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = buttons.length - 1;
    else return;
    event.preventDefault();
    buttons[next]?.focus();
  }

  const [exampleOpen, setExampleOpen] = useState(false);
  const workspace = (
    <div
      className={`investigation ${resolved && expanded ? "with-inspector" : ""}`}
    >
      <section
        className="entity-panel"
        aria-labelledby={`${idPrefix}entities-heading`}
      >
        <div className="panel-heading">
          <div>
            <span className="eyebrow">RESULT EXPLORER</span>
            <h2 id={`${idPrefix}entities-heading`}>
              Entities <span className="muted">{entries.length}</span>
            </h2>
          </div>
          <span className="small-tag">List view</span>
        </div>
        <p className="list-help">
          Tab to explore · ↑ ↓ to move · Enter to inspect
        </p>
        <div ref={list} className="entity-list" tabIndex={-1}>
          {entries.map(({ kind, entity }, index) => {
            const active =
              selection?.kind === kind && selection.id === entity.id;
            const title =
              "labels" in entity
                ? entity.labels.join(" · ") || "Unlabelled node"
                : entity.type;
            return (
              <Fragment key={JSON.stringify([kind, entity.id])}>
                <Button
                  variant="entity"
                  type="button"
                  className={`entity-row ${active ? "selected" : ""}`}
                  aria-pressed={active}
                  aria-label={`${kind} ${entity.id}: ${title}`}
                  aria-describedby={`${listDescriptionId}-${index}`}
                  data-kind={kind}
                  data-entity-id={entity.id}
                  onKeyDown={navigate}
                  onClick={() => {
                    setCollapsedKey(null);
                    onSelectionChange({ kind, id: entity.id });
                  }}
                >
                  <span className={`entity-icon ${kind}`} aria-hidden="true">
                    {kind === "node" ? "○" : "↗"}
                  </span>
                  <span
                    className="entity-copy"
                    id={`${listDescriptionId}-${index}`}
                  >
                    <span className="entity-title">
                      {"labels" in entity ? nodeName(entity.id) : title}
                    </span>
                    {"labels" in entity && (
                      <span className="muted">{title}</span>
                    )}
                    <span className="entity-id">
                      {kind} <code>{JSON.stringify(entity.id)}</code>
                    </span>
                    {"source" in entity && (
                      <span className="edge-direction">
                        <span className="endpoint-names">
                          {nodeName(entity.source)} → {nodeName(entity.target)}
                        </span>
                        <code>{JSON.stringify(entity.source)}</code> →{" "}
                        <code>{JSON.stringify(entity.target)}</code>
                        {entity.source === entity.target && " · self-loop"}
                        <span className="relationship-hint">
                          {Object.hasOwn(entity.properties, "since")
                            ? `since ${JSON.stringify(entity.properties.since)}`
                            : "No since property"}
                        </span>
                      </span>
                    )}
                  </span>
                  <span aria-hidden="true" className="row-chevron">
                    ›
                  </span>
                </Button>
                {kind === "node" && (
                  <fieldset
                    aria-label={`Compare node ${JSON.stringify(entity.id)}`}
                  >
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => pick("a", entity.id)}
                    >
                      Use as A
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => pick("b", entity.id)}
                    >
                      Use as B
                    </Button>
                  </fieldset>
                )}
                {(kind === "node"
                  ? highlights.nodes
                  : highlights.relationships
                ).has(entity.id) && (
                  <span>
                    {(kind === "node"
                      ? highlights.nodes
                      : highlights.relationships
                    ).get(entity.id)}{" "}
                    comparison evidence
                  </span>
                )}
                {active && (
                  <Button
                    type="button"
                    className="view-details"
                    aria-controls={`${idPrefix}entity-inspector`}
                    aria-expanded={expanded}
                    onClick={() => {
                      setCollapsedKey(null);
                      setRevealRequest((request) => request + 1);
                    }}
                  >
                    View selected details
                  </Button>
                )}
              </Fragment>
            );
          })}
          {!entries.length && (
            <div className="empty-list">
              <h3>No entities returned</h3>
              <p>
                This result contains no nodes or relationships. Load the sample
                to explore.
              </p>
            </div>
          )}
        </div>
        <div className="list-footer">
          IDs are exact and scoped by entity kind.
        </div>
      </section>

      <section
        className="graph-panel"
        aria-labelledby={`${idPrefix}graph-heading`}
      >
        <div className="panel-heading">
          <div>
            <span className="eyebrow">INVESTIGATION CANVAS</span>
            <h2 id={`${idPrefix}graph-heading`}>Graph</h2>
          </div>
          <span className="status-pill">
            <span />
            {children ? "Graph view" : "Renderer not connected"}
          </span>
        </div>
        <ExplorationPanel
          graph={visibleGraph}
          selection={selection}
          onSelectionChange={onSelectionChange}
          provenance={`${provenance} · ${visibleGraph.relationships.length} / ${graph.relationships.length} loaded relationship records visible`}
        />
        <div className="graph-content">
          <EvidencePanel
            graph={graph}
            projection={projection}
            filter={filter}
            onFilterChange={setFilter}
            selection={selection}
            onSelectionChange={onSelectionChange}
            timeState={timeState}
            time={timeEvidence?.kind === "ready" ? timeEvidence.time : null}
            onTimeChange={changeTime}
            timeKey={timeSession.generation}
          />
          <EvidenceGraphContext value={visibleGraph}>
            {children ?? (
              <div className="canvas-empty">
                <div className="canvas-symbol" aria-hidden="true">
                  ↗
                </div>
                <span className="eyebrow">ROOM FOR THE BIG PICTURE</span>
                <h3>Your graph belongs here.</h3>
                <p>
                  The renderer is not connected yet. Every entity is available
                  in the list, ready to inspect with your keyboard.
                </p>
                <a href={`#${idPrefix}entities-heading`}>
                  Explore the entity list <span aria-hidden="true">↖</span>
                </a>
              </div>
            )}
          </EvidenceGraphContext>
        </div>
        <div className="canvas-footer">
          <span>
            {visibleGraph.nodes.length} / {graph.nodes.length} nodes ·{" "}
            {visibleGraph.relationships.length} / {graph.relationships.length}{" "}
            relationship records visible / loaded
          </span>
          <span>{provenance}</span>
        </div>
      </section>

      {resolved && (
        <aside
          id={`${idPrefix}entity-inspector`}
          className={`inspector ${expanded ? "" : "collapsed"}`}
          aria-label="Entity inspector"
          onKeyDown={(event) => {
            if (event.key === "Escape" && expanded) {
              event.preventDefault();
              close();
            }
          }}
        >
          {expanded ? (
            <>
              <div className="panel-heading">
                <div>
                  <span className="eyebrow">ENTITY INSPECTOR</span>
                  <h2>{resolved.kind === "node" ? "Node" : "Relationship"}</h2>
                </div>
                <Button
                  ref={closeButton}
                  variant="ghost"
                  size="icon"
                  type="button"
                  className="icon-button"
                  aria-label="Close inspector"
                  onClick={close}
                >
                  ×
                </Button>
              </div>
              <div className="inspector-body">
                <span className="small-tag">{resolved.kind}</span>
                <h3 className="inspector-id">
                  {resolved.kind === "node"
                    ? nodeName(resolved.entity.id)
                    : `${resolved.entity.type} relationship`}
                </h3>
                <details className="exact-identity">
                  <summary>Exact {resolved.kind} ID</summary>
                  <code>{JSON.stringify(resolved.entity.id)}</code>
                </details>
                {resolved.kind === "node" ? (
                  <>
                    <h4>Labels</h4>
                    <div className="labels">
                      {resolved.entity.labels.map((label) => (
                        <span className="label" key={label}>
                          {label}
                        </span>
                      ))}
                      {!resolved.entity.labels.length && <p>No labels</p>}
                    </div>
                  </>
                ) : (
                  <>
                    <h4>Type</h4>
                    <p className="relationship-type">{resolved.entity.type}</p>
                    <h4>Direction</h4>
                    <p className="direction">
                      {nodeName(resolved.entity.source)}
                      <span> → </span>
                      {nodeName(resolved.entity.target)}
                    </p>
                    <details className="exact-identity">
                      <summary>Exact endpoint IDs</summary>
                      <code>
                        {JSON.stringify(resolved.entity.source)} →{" "}
                        {JSON.stringify(resolved.entity.target)}
                      </code>
                    </details>
                    <p className="muted">
                      Source → target
                      {resolved.entity.source === resolved.entity.target
                        ? " · self-loop"
                        : ""}
                    </p>
                  </>
                )}
                <div className="properties-heading">
                  <h4>Properties</h4>
                  <span className="muted">
                    {Object.keys(resolved.entity.properties).length}
                  </span>
                </div>
                {Object.entries(resolved.entity.properties).length ? (
                  <dl className="properties">
                    {Object.entries(resolved.entity.properties).map(
                      ([key, value]) => (
                        <div key={key}>
                          <dt>{key}</dt>
                          <dd>
                            <code>{JSON.stringify(value, null, 2)}</code>
                            <span className="value-type">
                              {value === null
                                ? "null"
                                : Array.isArray(value)
                                  ? "array"
                                  : typeof value}
                            </span>
                          </dd>
                        </div>
                      ),
                    )}
                  </dl>
                ) : (
                  <p className="muted">No properties</p>
                )}
              </div>
              <div className="inspector-footer">
                <Button
                  variant="link"
                  type="button"
                  className="text-button"
                  onClick={() => {
                    close();
                    onSelectionChange(null);
                  }}
                >
                  Clear selection
                </Button>
                <span className="muted">Esc to close</span>
              </div>
            </>
          ) : (
            <Button
              variant="outline"
              type="button"
              className="reopen"
              aria-expanded={false}
              onClick={() => setCollapsedKey(null)}
            >
              Open inspector
            </Button>
          )}
        </aside>
      )}
    </div>
  );
  return (
    <ComparisonWorkspaceContext
      value={{
        pick,
        evidence,
        registerView,
        aId: comparison.aId,
        bId: comparison.bId,
      }}
    >
      <ExplorationProvider>
        {offerExample && (
          <div className="exploration">
            <Button
              variant="outline"
              aria-expanded={exampleOpen}
              onClick={() => setExampleOpen(!exampleOpen)}
            >
              {exampleOpen
                ? "Close built-in route example"
                : "Open built-in route example"}
            </Button>
            {exampleOpen && <ExplorationExampleWorkspace theme={theme} />}
          </div>
        )}
        <div hidden={exampleOpen}>{workspace}</div>
      </ExplorationProvider>
      <ComparisonPanel
        graph={loadedGraph}
        visibleNodeIds={new Set(visibleGraph.nodes.map((node) => node.id))}
        visibleRelationshipIds={
          new Set(visibleGraph.relationships.map((record) => record.id))
        }
        state={comparison}
        onChange={(next, action) => {
          if (action.type === "pick" && action.id !== null) captureComparison();
          setComparison(next);
        }}
        onSelectionChange={(target) => {
          setCollapsedKey(null);
          onSelectionChange(target);
        }}
        onRestore={() => {
          if (saved.current) {
            onSelectionChange(saved.current.selection);
            setCollapsedKey(saved.current.collapsedKey);
          }
          view.current?.restore();
        }}
        onFocusRequest={(reason, target) => {
          if (reason === "clear") {
            const previous = saved.current;
            saved.current = null;
            if (previous?.focus?.isConnected)
              previous.focus.focus({ preventScroll: true });
            else focusEntity(previous?.selection ?? selection);
          } else focusEntity(target);
        }}
      />
    </ComparisonWorkspaceContext>
  );
}
