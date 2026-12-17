"use client";

import { useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Graph } from "../model";
import { TimeBrush } from "./brush-control";
import type { TimeControlsAction, TimeControlsState } from "./controls-state";
import type { Granularity, TimeModel } from "./model";

const pageSize = 48;
const label = (time: number, granularity: Granularity) => {
  const iso = new Date(time).toISOString();
  const yearLength = iso.startsWith("+") || iso.startsWith("-") ? 7 : 4;
  return iso.slice(
    0,
    yearLength + (granularity === "year" ? 0 : granularity === "month" ? 3 : 6),
  );
};

export function TimeControls({
  graph,
  state,
  time,
  onChange,
}: {
  graph: Graph;
  state: TimeControlsState;
  time: TimeModel | null;
  onChange: (action: TimeControlsAction) => void;
}) {
  const id = useId();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const fields = useMemo(
    () =>
      [
        ...new Set(
          graph.relationships.flatMap((record) =>
            Object.keys(record.properties),
          ),
        ),
      ].sort(),
    [graph],
  );
  const matches = fields.filter((field) => field.includes(search));
  const choices = matches.slice(0, 100);
  if (matches.includes(search) && !choices.includes(search)) {
    choices[choices.length - 1] = search;
  }
  const buckets = time?.buckets ?? [];
  const currentPage = Math.min(
    page,
    Math.max(0, Math.ceil(buckets.length / pageSize) - 1),
  );
  const shown = buckets.slice(
    currentPage * pageSize,
    (currentPage + 1) * pageSize,
  );
  const maximum = buckets.reduce(
    (max, bucket) => Math.max(max, bucket.relationshipRecords),
    1,
  );
  return (
    <section className="time-controls" aria-label="Loaded relationship time">
      <h3>Time evidence · opt in</h3>
      <p id={`${id}-help`}>
        Stored relationship events only. UTC · weeks start Monday. A year is a
        year, never an inferred January event or active duration. Empty buckets
        do not imply no connection.
      </p>
      <label>
        Find relationship property
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </label>
      <label>
        Time property
        <select
          value={
            state.field === null
              ? ""
              : choices.includes(state.field)
                ? String(choices.indexOf(state.field))
                : "selected"
          }
          aria-describedby={`${id}-help`}
          onChange={(event) => {
            const index = event.target.value;
            onChange({
              type: "field",
              field:
                index === "" ? null : (choices[Number(index)] ?? state.field),
            });
            setPage(0);
          }}
        >
          <option value="">Time off</option>
          {state.field !== null && !choices.includes(state.field) && (
            <option value="selected">{JSON.stringify(state.field)}</option>
          )}
          {choices.map((field, index) => (
            <option key={field} value={index}>
              {JSON.stringify(field)}
            </option>
          ))}
        </select>
      </label>
      <p>
        {matches.length} matching properties; showing at most 100. Search to
        narrow.
      </p>
      {time && (
        <>
          <label>
            Bucket size
            <select
              value={state.granularity}
              onChange={(event) => {
                const granularity = event.target.value as Granularity;
                if (time.supportedGranularities.includes(granularity)) {
                  onChange({ type: "granularity", granularity });
                  setPage(0);
                }
              }}
            >
              {!time.supportedGranularities.includes(state.granularity) && (
                <option value={state.granularity}>
                  {state.granularity} · no compatible records
                </option>
              )}
              {time.supportedGranularities.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <TimeBrush state={state} time={time} onChange={onChange} />
          <form
            onSubmit={(event) => {
              event.preventDefault();
              onChange({ type: "apply" });
            }}
            noValidate
          >
            <label>
              Start inclusive (UTC)
              <input
                type="text"
                inputMode="numeric"
                placeholder="YYYY-MM-DD"
                value={state.start}
                aria-invalid={!!state.error}
                aria-describedby={`${id}-bounds ${id}-error`}
                onChange={(event) =>
                  onChange({
                    type: "edit",
                    bound: "start",
                    value: event.target.value,
                  })
                }
              />
            </label>
            <label>
              End exclusive (UTC)
              <input
                type="text"
                inputMode="numeric"
                placeholder="YYYY-MM-DD"
                value={state.end}
                aria-invalid={!!state.error}
                aria-describedby={`${id}-bounds ${id}-error`}
                onChange={(event) =>
                  onChange({
                    type: "edit",
                    bound: "end",
                    value: event.target.value,
                  })
                }
              />
            </label>
            <Button type="submit" variant="outline">
              Apply time range
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => onChange({ type: "clear" })}
            >
              Clear time range
            </Button>
          </form>
          <p id={`${id}-bounds`}>
            Enter YYYY-MM-DD. Only wholly contained time precision envelopes
            match [start, end). Edits apply only on Apply or Enter; bucket size
            preserves the applied range.
          </p>
          <p id={`${id}-error`} role="alert">
            {state.error}
          </p>
          <p role="status">
            {state.range
              ? `Applied UTC [${new Date(state.range.start).toISOString().slice(0, 10)}, ${new Date(state.range.end).toISOString().slice(0, 10)})`
              : "No time range applied"}{" "}
            · {time.rangeResults.relationshipRecords} relationship records ·{" "}
            {time.rangeResults.uniqueNodes} unique event endpoints (visible
            graph nodes counted above).
          </p>
          <p>
            {time.unknown.relationshipRecords} unknown ·{" "}
            {time.invalid.relationshipRecords} invalid ·{" "}
            {time.lowerPrecision.relationshipRecords} lower precision / partial
            overlap · {time.outside.relationshipRecords} outside. Clear time
            range recovers records under current graph filters. Diagnostic
            groups are not additional histogram totals.
          </p>
          <p>
            Histogram of current non-time filters, independent of applied range.{" "}
            {buckets.length} nonempty UTC buckets. Only compatible precision is
            plotted; gaps are omitted. Bars share a maximum of {maximum} records
            across all pages.
          </p>
          <ol
            className="time-histogram"
            aria-label="Relationship records per UTC bucket"
          >
            {shown.map((bucket) => (
              <li key={bucket.start}>
                <span>
                  {label(bucket.start, state.granularity)}
                  {state.granularity === "week" ? " week" : ""}
                </span>
                <meter
                  min={0}
                  max={maximum}
                  value={bucket.relationshipRecords}
                  aria-label={`${label(bucket.start, state.granularity)} relationship records`}
                />
                <span>
                  {bucket.relationshipRecords} records · {bucket.uniqueNodes}{" "}
                  endpoints
                </span>
              </li>
            ))}
          </ol>
          {!buckets.length && (
            <p>No compatible dated records at this bucket size.</p>
          )}
          {buckets.length > pageSize && (
            <div className="query-actions">
              <Button
                type="button"
                variant="outline"
                disabled={currentPage === 0}
                onClick={() => setPage(currentPage - 1)}
              >
                Previous buckets
              </Button>
              <span>
                Page {currentPage + 1} of {Math.ceil(buckets.length / pageSize)}
              </span>
              <Button
                type="button"
                variant="outline"
                disabled={(currentPage + 1) * pageSize >= buckets.length}
                onClick={() => setPage(currentPage + 1)}
              >
                Next buckets
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
