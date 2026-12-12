import type { QueryState } from ".";

export const measuredDuration = (value: number | null | undefined) =>
  value != null && Number.isFinite(value) && value >= 0
    ? `${value.toFixed(1)} ms`
    : "Unknown";
const observed = (value: number | null | undefined) =>
  value == null ? "Unknown" : new Date(value).toISOString();

/** Local, bounded observations only; opening this panel never sends a read. */
export function ReadDiagnostics({
  state,
  displayed,
}: {
  state: QueryState;
  displayed: {
    source: "sample" | "live";
    nodes: number;
    relationships: number;
  };
}) {
  const accepted = state.result;
  const status = {
    idle: "No live read observed. Connection unverified.",
    loading:
      "Read pending. Current connection unverified until this read completes.",
    success: "Last read succeeded. This does not verify the connection now.",
    cancelled:
      "Read cancelled. Completion and current connection unverified. Retry read explicitly using the controls above.",
    error:
      "Read failed. Current connection unverified. Retry read explicitly using the controls above.",
  }[state.status];
  return (
    <details className="read-controls">
      <summary>Read diagnostics · {state.status}</summary>
      <p>
        {status} Previous useful graph remains available without a connection.
      </p>
      <dl>
        <dt>Current attempt started (UTC)</dt>
        <dd>{observed(state.attempt?.startedAt)}</dd>
        <dt>Current attempt finished or stopped (UTC)</dt>
        <dd>{observed(state.attempt?.finishedAt)}</dd>
        <dt>Current attempt end-to-end request</dt>
        <dd>{measuredDuration(state.attempt?.requestMs)}</dd>
        <dt>Last accepted live read (UTC)</dt>
        <dd>{observed(accepted?.observedAt)}</dd>
        <dt>Records returned by last accepted page</dt>
        <dd>{accepted?.recordCount ?? "Unknown"}</dd>
        <dt>Currently displayed entities ({displayed.source})</dt>
        <dd>
          {displayed.nodes} nodes · {displayed.relationships} relationships
        </dd>
        <dt>Last accepted end-to-end request</dt>
        <dd>{measuredDuration(accepted?.requestMs)}</dd>
        <dt>Server summary · result available after</dt>
        <dd>{measuredDuration(accepted?.summary?.availableAfterMs)}</dd>
        <dt>Server summary · result consumed after</dt>
        <dd>{measuredDuration(accepted?.summary?.consumedAfterMs)}</dd>
        <dt>Client display time</dt>
        <dd>Unknown</dd>
      </dl>
      <p>
        Freshness is the last accepted observation, not a live health check.
        Request time includes transport and server handling up to response or
        failure, before client decoding and merging. Server summary values are
        driver observations from that accepted read; they do not isolate a
        database bottleneck. Client rendering is not instrumented. Page rows and
        deduplicated displayed entities measure different things; totals beyond
        loaded data are unknown.
      </p>
    </details>
  );
}
