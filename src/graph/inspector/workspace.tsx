"use client";

import {
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import type { Graph } from "../model";
import { nodeCaption } from "./caption";
import { ExplorationProvider } from "./exploration-context";
import { ExplorationExampleWorkspace } from "./exploration-example-workspace";
import { ExplorationPanel } from "./exploration-panel";
import { type EntitySelection, resolveSelection } from "./selection";

export interface GraphWorkspaceProps {
  graph: Graph;
  selection: EntitySelection | null;
  onSelectionChange: (selection: EntitySelection | null) => void;
  /** Renderer integration point. Selection stays owned by the caller. */
  children?: ReactNode;
  provenance?: string;
  offerExample?: boolean;
  idPrefix?: string;
  theme?: "light" | "dark";
}

export function GraphWorkspace({
  graph,
  selection,
  onSelectionChange,
  children,
  provenance = "Sample data · no database connection",
  offerExample = true,
  idPrefix = "",
  theme = "dark",
}: GraphWorkspaceProps) {
  const [exampleOpen, setExampleOpen] = useState(false);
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
  const resolved = resolveSelection(graph, selection);
  const entries = [
    ...graph.nodes.map((entity) => ({ kind: "node" as const, entity })),
    ...graph.relationships.map((entity) => ({
      kind: "relationship" as const,
      entity,
    })),
  ];

  function nodeName(id: string) {
    return nodeCaption(graph, id);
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

  return (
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
      <div hidden={exampleOpen}>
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
            <div ref={list} className="entity-list">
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
                      <span
                        className={`entity-icon ${kind}`}
                        aria-hidden="true"
                      >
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
                              {nodeName(entity.source)} →{" "}
                              {nodeName(entity.target)}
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
                    This result contains no nodes or relationships. Load the
                    sample to explore.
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
              graph={graph}
              selection={selection}
              onSelectionChange={onSelectionChange}
              provenance={provenance}
            />
            <div className="graph-content">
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
            </div>
            <div className="canvas-footer">
              <span>
                {graph.nodes.length} nodes · {graph.relationships.length}{" "}
                relationships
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
                      <h2>
                        {resolved.kind === "node" ? "Node" : "Relationship"}
                      </h2>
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
                        <p className="relationship-type">
                          {resolved.entity.type}
                        </p>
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
      </div>
    </ExplorationProvider>
  );
}
