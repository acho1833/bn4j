"use client";

import { createTRPCClient, httpLink } from "@trpc/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CatalogPanel } from "../graph/catalog/panel";
import { nodeCaption as sourceName } from "../graph/inspector/caption";
import type { EntitySelection } from "../graph/inspector/selection";
import { GraphWorkspace } from "../graph/inspector/workspace";
import type { Graph } from "../graph/model";
import type { NeighborhoodScope } from "../graph/query";
import { ReadDiagnostics } from "../graph/query/read-diagnostics";
import { SessionDraft } from "../graph/query/session-draft";
import { scopeIdentity, type WorkspaceRequest } from "../graph/query/workspace";
import { InvestigationScene } from "../graph/view/workspace-scene";
import { syntheticOperations } from "../graph/workspaces/client";
import { WorkspaceTabStrip } from "../graph/workspaces/tab-strip";
import { activeInvestigationStatus } from "../graph/workspaces/tab-strip-state";
import type { AppRouter } from "../server/router";
import { createSampleTabs } from "./sample-tabs";
import "../graph/view/workspace.css";

function describe(request: WorkspaceRequest | null, graph: Graph) {
  if (!request) return "No live request yet";
  return request.operation === "initial"
    ? `Initial preset · ${request.limit} rows`
    : `${request.scope.direction} · ${request.scope.relationshipType ?? "all types"} · source ${sourceName(graph, request.scope.nodeId)} · ${request.limit} rows per page`;
}

export function SampleWorkspace({ sample }: { sample: Graph }) {
  const [client] = useState(() =>
    createTRPCClient<AppRouter>({ links: [httpLink({ url: "/api/trpc" })] }),
  );
  const [tabs] = useState(() =>
    createSampleTabs(sample, client, () =>
      syntheticOperations(client.workspaces, sample),
    ),
  );
  const [tabState, setTabState] = useState(tabs.summary);
  const [theme, setTheme] = useState<"light" | "dark">("dark");
  const refresh = useCallback(() => setTabState(tabs.summary()), [tabs]);
  useEffect(() => {
    let mounted = true;
    void tabs
      .initialize()
      .then(() => {
        if (mounted) refresh();
      })
      .catch(() => {
        if (mounted) refresh();
      });
    return () => {
      mounted = false;
    };
  }, [tabs, refresh]);
  return (
    <main className="workspace" data-theme={theme}>
      <WorkspaceTabStrip
        controller={tabs.controller}
        state={{ ...tabState, failure: null }}
        onRefresh={refresh}
        panelId="active-investigation"
      />
      <p className="workspace-session-notice">
        Session drafts only · closing a tab keeps its investigation until reload
        unless explicitly saved. Camera, pins and placements stay with each
        investigation; local filters stay with each investigation and source
        until an unrelated graph replacement. Filters are session-only by
        default: use Save sample including filters to explicitly include them.
        Save sample stores the named built-in synthetic graph, camera, pins,
        placements and selection in unencrypted local workspace storage. Drafts
        and favorites are never included. Live data cannot be saved here. Only
        the last active saved sample restores; no live query runs on open. Saved
        time uses this device's clock and survives reload for new saves; older
        saves have unknown time. Restored samples are marked stale.
      </p>
      <Button
        onClick={() => {
          const pending = tabs.save();
          refresh();
          void pending.finally(refresh);
        }}
      >
        Save sample
      </Button>
      <Button
        disabled={tabs.current().view.mode !== "sample"}
        onClick={() => {
          const pending = tabs.save({ includeFilters: true });
          refresh();
          void pending.finally(refresh);
        }}
      >
        Save sample including filters
      </Button>
      <Button
        onClick={() => {
          const session = tabs.current();
          tabs.filter(session.key, session.view.mode).onFilterChange({});
          refresh();
        }}
      >
        Clear local filters
      </Button>
      <p
        role="status"
        aria-label="Active investigation status"
        aria-live="polite"
      >
        {activeInvestigationStatus(tabState)}
      </p>
      <section
        id="active-investigation"
        aria-label={`Active workspace: ${tabs.current().name}`}
      >
        <ActiveInvestigation
          key={tabs.consumerKey()}
          tabs={tabs}
          client={client}
          theme={theme}
          setTheme={setTheme}
          onRefresh={refresh}
        />
      </section>
    </main>
  );
}

function ActiveInvestigation({
  tabs,
  client,
  theme,
  setTheme,
  onRefresh,
}: {
  tabs: ReturnType<typeof createSampleTabs>;
  client: ReturnType<typeof createTRPCClient<AppRouter>>;
  theme: "light" | "dark";
  setTheme: (theme: "light" | "dark") => void;
  onRefresh: () => void;
}) {
  const [session] = useState(tabs.current);
  const { sample, live } = session;
  const [state, setState] = useState(live.getState);
  const [mode, setMode] = useState(session.view.mode);
  const [selection, setSelection] = useState<EntitySelection | null>(
    session.view.selection,
  );
  const [direction, setDirection] = useState<NeighborhoodScope["direction"]>(
    session.view.direction,
  );
  const [relationshipType, setRelationshipType] = useState(
    session.view.relationshipType,
  );
  const [limit, setLimit] = useState(session.view.limit);
  const [loadingVisible, setLoadingVisible] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(session.view.detailsOpen);
  useEffect(() => {
    tabs.updateView(session.key, {
      mode,
      selection,
      direction,
      relationshipType,
      limit,
      detailsOpen,
    });
    onRefresh();
  }, [
    session,
    mode,
    selection,
    direction,
    relationshipType,
    limit,
    detailsOpen,
    onRefresh,
    tabs,
  ]);
  const detailsTrigger = useRef<HTMLButtonElement>(null);
  function closeDetails() {
    setDetailsOpen(false);
    detailsTrigger.current?.focus();
  }
  const graph = mode === "sample" ? sample : state.graph;
  const { sceneState } = tabs.scene(session.key, mode, onRefresh);
  const draft = tabs.draft(session.key, mode);
  const localFilters = tabs.filter(session.key, mode);
  const scope: NeighborhoodScope | null =
    selection?.kind === "node"
      ? {
          nodeId: selection.id,
          direction,
          relationshipType: relationshipType || null,
        }
      : null;
  const scopeKey = scope ? scopeIdentity(scope) : null;
  const sourceRecords = scope
    ? graph.relationships.filter(
        (edge) => edge.source === scope.nodeId || edge.target === scope.nodeId,
      )
    : [];
  const otherIds = new Set(
    sourceRecords
      .flatMap((edge) => [edge.source, edge.target])
      .filter((id) => id !== scope?.nodeId),
  );
  const activePage =
    mode === "live" && scopeKey !== null && state.pageScope === scopeKey
      ? state.result
      : null;
  const busy = state.status === "loading";
  useEffect(() => () => live.cancel(), [live]);
  useEffect(() => {
    if (!busy) {
      setLoadingVisible(false);
      return;
    }
    const timer = setTimeout(() => setLoadingVisible(true), 180);
    return () => clearTimeout(timer);
  }, [busy]);
  function updateScope(next: NeighborhoodScope | null) {
    live.setScope(next);
    setState(live.getState());
  }
  function chooseSelection(next: EntitySelection | null) {
    setSelection(next);
    updateScope(
      next?.kind === "node"
        ? {
            nodeId: next.id,
            direction,
            relationshipType: relationshipType || null,
          }
        : null,
    );
  }
  async function run(request: WorkspaceRequest) {
    const pending = tabs.run(session.key, request);
    setState(live.getState());
    if (!(await pending)) return;
    const next = live.getState();
    setState(next);
    setMode(session.view.mode);
    setSelection(session.view.selection);
    onRefresh();
  }
  const status =
    mode === "sample" &&
    !["loading", "error", "cancelled"].includes(state.status)
      ? "Explorable sample · built-in synthetic fixture"
      : state.status === "loading"
        ? loadingVisible
          ? "Loading read-only page… Previous useful graph retained."
          : "Request started"
        : state.status === "error"
          ? `Read failed (${state.error}). Previous useful graph retained.`
          : state.status === "cancelled"
            ? "Read cancelled. Previous useful graph retained."
            : state.status === "idle"
              ? "Live session · run the preset to begin"
              : state.result?.empty
                ? "Empty result · no nodes returned"
                : state.result?.partial
                  ? "Partial result · more records exist; no total inferred"
                  : "Read complete";
  const types = [
    ...new Set(graph.relationships.map((edge) => edge.type)),
  ].sort();
  return (
    <>
      <header className="topbar">
        <a href="#main-workspace" className="brand">
          <span className="brand-mark" aria-hidden="true">
            b<span>4</span>
          </span>
          BN4J
          <span className="brand-divider" />
          Workspace
        </a>
        <div className="topbar-actions">
          <span className="sample-badge">
            {mode === "sample" ? "SAMPLE WORKSPACE" : "LIVE · READ ONLY"}
          </span>
          <Button
            variant="outline"
            className="theme-button"
            onClick={() => setTheme(theme === "light" ? "dark" : "light")}
          >
            {theme === "light" ? "Dark theme" : "Light theme"}
          </Button>
        </div>
      </header>
      <section
        id="main-workspace"
        className="query-summary"
        aria-label="Read-only query controls"
      >
        <div className="query-label">
          <span className="query-dot" />
          <strong>
            {mode === "sample" ? "People & connections" : "Live investigation"}
          </strong>
          <span className="muted">
            {graph.nodes.length} nodes · {graph.relationships.length}{" "}
            relationship records ·{" "}
            {
              graph.relationships.filter((edge) => edge.source === edge.target)
                .length
            }{" "}
            loops
          </span>
        </div>
        <div className="query-actions">
          <label>
            Page rows{" "}
            <input
              aria-label="Page rows"
              type="number"
              min={1}
              max={500}
              value={limit}
              onChange={(event) => setLimit(Number(event.target.value))}
            />
          </label>
          <Button
            variant="outline"
            disabled={
              busy || !Number.isInteger(limit) || limit < 1 || limit > 500
            }
            onClick={() => void run({ operation: "initial", limit })}
          >
            Run live preset
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              tabs.showSample(session.key);
              setState(live.getState());
              setMode("sample");
              setSelection(null);
            }}
          >
            Show sample
          </Button>
          {busy && (
            <Button
              variant="outline"
              onClick={() => {
                live.cancel();
                setState(live.getState());
              }}
            >
              Cancel read
            </Button>
          )}
          {(state.status === "error" || state.status === "cancelled") &&
            state.request && (
              <Button
                variant="outline"
                disabled={
                  state.request.operation === "neighborhood" &&
                  (!scope || scopeIdentity(state.request.scope) !== scopeKey)
                }
                onClick={() => {
                  if (state.request) void run(state.request);
                }}
              >
                Retry read
              </Button>
            )}
        </div>
        <p className="read-status" role="status" aria-live="polite">
          {status}
        </p>
        <nav className="workspace-jumps" aria-label="Workspace sections">
          <a href="#entities-heading">Jump to entities</a>
          <a href="#entity-inspector">Jump to details</a>
          <Button
            ref={detailsTrigger}
            variant="outline"
            aria-expanded={detailsOpen}
            aria-controls="query-details"
            onClick={() => setDetailsOpen(!detailsOpen)}
          >
            Filters & Cypher · Query details
          </Button>
        </nav>
        <ReadDiagnostics
          state={state}
          displayed={{
            source: mode,
            nodes: graph.nodes.length,
            relationships: graph.relationships.length,
          }}
        />
        <p className="query-scope">
          {scope
            ? `Selected source: ${sourceName(graph, scope.nodeId)} · ${direction} · ${relationshipType || "all types"}`
            : "Select a node to inspect its neighborhood scope."}
          {mode === "live" && (
            <> · Last accepted: {describe(state.successful, graph)}</>
          )}
        </p>
        <fieldset
          id="query-details"
          className="query-details"
          aria-label="Query details"
          hidden={!detailsOpen}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              closeDetails();
            }
          }}
        >
          <Button
            variant="ghost"
            className="close-query-details"
            onClick={closeDetails}
          >
            Close query details
          </Button>
          <details className="read-controls" open>
            <summary>Filters · selective expansion</summary>
            <p>
              Select a node, choose direction and type, then request a bounded
              page. Selection never fetches. Filters apply to future reads;
              loaded records remain recoverable.
            </p>
            <CatalogPanel
              graph={graph}
              source={JSON.stringify([
                mode,
                "neo4j",
                selection?.kind,
                selection?.id,
              ])}
              online={mode === "live"}
              client={client.catalog}
              onChooseType={(type) => {
                setRelationshipType(type);
                updateScope(
                  scope ? { ...scope, relationshipType: type } : null,
                );
              }}
            />
            <div className="query-actions">
              <label>
                Direction{" "}
                <select
                  value={direction}
                  onChange={(event) => {
                    const value = event.target
                      .value as NeighborhoodScope["direction"];
                    setDirection(value);
                    updateScope(scope ? { ...scope, direction: value } : null);
                  }}
                >
                  <option value="both">Both directions</option>
                  <option value="incoming">Incoming</option>
                  <option value="outgoing">Outgoing</option>
                </select>
              </label>
              <label>
                Relationship type{" "}
                <input
                  list="relationship-types"
                  placeholder="All types"
                  value={relationshipType}
                  maxLength={256}
                  onChange={(event) => {
                    setRelationshipType(event.target.value);
                    updateScope(
                      scope
                        ? {
                            ...scope,
                            relationshipType: event.target.value || null,
                          }
                        : null,
                    );
                  }}
                />
              </label>
              <datalist id="relationship-types">
                {types.map((type) => (
                  <option key={type} value={type} />
                ))}
              </datalist>
              <Button
                variant="outline"
                disabled={
                  mode !== "live" ||
                  !scope ||
                  busy ||
                  activePage?.exhausted ||
                  !Number.isInteger(limit) ||
                  limit < 1 ||
                  limit > 500
                }
                onClick={() => {
                  if (scope)
                    void run({ operation: "neighborhood", scope, limit });
                }}
              >
                {activePage?.partial
                  ? "Load next page"
                  : "Expand selected node"}
              </Button>
            </div>
            <p>
              {mode === "sample"
                ? "Sample only. Run the live preset before expanding live data."
                : scope
                  ? `Source ${sourceName(graph, scope.nodeId)} · loaded across filters: ${otherIds.size} unique other nodes · ${sourceRecords.length} relationship records (including ${sourceRecords.filter((edge) => edge.source === edge.target).length} loops)`
                  : "Select a live node to expand."}{" "}
              Types suggested from loaded data; enter an exact type for unseen
              data.
            </p>
            {scope && (
              <details>
                <summary>Preview expansion request</summary>
                <p>
                  Draft only. Expand selected node explicitly to execute this
                  fixed read-only request.
                </p>
                <pre>
                  {JSON.stringify(
                    { operation: "neighborhood", scope, limit },
                    null,
                    2,
                  )}
                </pre>
              </details>
            )}
            {activePage && (
              <p>
                Added {activePage.addedNeighbors} neighbors ·{" "}
                {activePage.relationshipRecords} relationship records on this
                page.{" "}
                {activePage.relationshipRecords === 0
                  ? "No matching relationship records for this source, direction and type on this page. This does not imply database-wide absence. "
                  : ""}
                {activePage.partial
                  ? "More relationship records available."
                  : "No more records in this scope."}{" "}
                {activePage.noNewNeighbors
                  ? "This page added no new identities."
                  : ""}
              </p>
            )}
          </details>
          <details className="read-controls" open>
            <summary>Cypher · read-only preset & parameters</summary>
            <p>
              Only fixed server presets run. No custom Cypher. Initial pages are
              bounded and cannot be continued; select a node for neighborhood
              paging.
            </p>
            {mode === "sample" ? (
              <p>Built-in synthetic fixture; no Cypher executed.</p>
            ) : (
              <>
                <p>
                  Displayed graph provenance:{" "}
                  {describe(state.successful, graph)}
                </p>
                {state.result && (
                  <>
                    <pre>{state.result.execution.template}</pre>
                    <pre>
                      {JSON.stringify(
                        state.result.execution.parameters,
                        null,
                        2,
                      )}
                    </pre>
                  </>
                )}
                <p>
                  Latest request: {describe(state.request, graph)} ·{" "}
                  {state.status}
                </p>
              </>
            )}
          </details>
          <SessionDraft
            key={mode}
            {...draft}
            onChange={(next) => {
              draft.onChange(next);
              onRefresh();
            }}
          />
          {scope && (
            <details className="read-controls">
              <summary>Exact source ID</summary>
              <code>{JSON.stringify(scope.nodeId)}</code>
            </details>
          )}
        </fieldset>
      </section>
      <GraphWorkspace
        theme={theme}
        graph={graph}
        filter={localFilters.filter}
        onFilterChange={(next) => {
          localFilters.onFilterChange(next);
          onRefresh();
        }}
        selection={selection}
        onSelectionChange={chooseSelection}
        provenance={
          mode === "sample"
            ? "Sample data · built-in synthetic fixture"
            : "Live data · retained successful reads"
        }
      >
        <InvestigationScene
          graph={graph}
          sceneState={sceneState}
          selection={selection}
          onSelectionChange={chooseSelection}
          theme={theme}
        />
      </GraphWorkspace>
      <footer className="workspace-footer">
        <span>Built for curiosity.</span>
        <span>
          {mode === "sample"
            ? "Sample workspace · Read-only fixture"
            : "Live investigation · Read-only server presets"}
        </span>
      </footer>
    </>
  );
}
