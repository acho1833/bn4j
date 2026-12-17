"use client";

import type { KeyboardEvent, PointerEvent } from "react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  type BrushPart,
  brushPoint,
  brushRange,
  keyboardRange,
  utcDate,
} from "./brush";
import type { TimeControlsAction, TimeControlsState } from "./controls-state";
import type { TimeModel, TimeRange } from "./model";

interface Gesture {
  pointer: number;
  part: BrushPart;
  anchor: number;
  clientX: number;
  width: number;
  original: TimeRange;
  owner: TimeControlsState;
  model: TimeModel;
  target: HTMLButtonElement;
}

function release(g: Gesture) {
  if (g.target.hasPointerCapture(g.pointer))
    g.target.releasePointerCapture(g.pointer);
}

export function TimeBrush({
  state,
  time,
  onChange,
}: {
  state: TimeControlsState;
  time: TimeModel;
  onChange: (action: TimeControlsAction) => void;
}) {
  const id = useId();
  const track = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const live = useRef({ state, time, onChange });
  live.current = { state, time, onChange };
  const [preview, setPreview] = useState<{
    owner: TimeControlsState;
    model: TimeModel;
    range: TimeRange;
  } | null>(null);
  const first = time.buckets[0];
  const last = time.buckets.at(-1);
  const candidateExtent =
    first && last
      ? {
          start: Math.min(first.start, state.range?.start ?? first.start),
          end: Math.max(last.end, state.range?.end ?? last.end),
        }
      : state.range;
  const extent =
    candidateExtent &&
    candidateExtent.start >= -62135596800000 &&
    candidateExtent.end <= 253402214400000
      ? candidateExtent
      : null;
  const active =
    preview?.owner === state && preview.model === time
      ? preview.range
      : state.range;
  const current = active ?? extent;
  const validOwner = (g: Gesture) =>
    live.current.state === g.owner && live.current.time === g.model;
  const point = (event: PointerEvent<HTMLButtonElement>, g?: Gesture) => {
    const rect = track.current?.getBoundingClientRect();
    if (!extent || !rect || !Number.isFinite(rect.width) || rect.width <= 0)
      return null;
    // Resize displacement must remain unsaturated, including grabs outside the
    // track. Clamp the resulting edge in brushRange, after applying displacement.
    if (g && (g.part === "start" || g.part === "end")) {
      const displaced =
        g.anchor +
        ((event.clientX - g.clientX) / g.width) * (extent.end - extent.start);
      // Saturate only calendar input, never the raw grip origin. A leap year
      // beyond either limit lets even year snapping exhaust manual offsets
      // before brushRange clamps to the literal extent. All dates stay valid.
      const headroom = 366 * 86_400_000;
      return Math.max(
        extent.start - headroom,
        Math.min(extent.end + headroom, displaced),
      );
    }
    return brushPoint(event.clientX, rect.left, rect.width, extent);
  };
  useLayoutEffect(
    () => () => {
      const g = gesture.current;
      if (g?.owner === state && g.model === time) {
        gesture.current = null;
        release(g);
      }
    },
    [state, time],
  );
  const cancel = () => {
    const g = gesture.current;
    gesture.current = null;
    setPreview(null);
    if (g) release(g);
  };
  const begin = (part: BrushPart, event: PointerEvent<HTMLButtonElement>) => {
    if (
      !extent ||
      !current ||
      live.current.state !== state ||
      live.current.time !== time ||
      !event.isPrimary ||
      event.button !== 0 ||
      gesture.current
    )
      return;
    const at = point(event);
    if (at === null) return;
    const width = track.current?.getBoundingClientRect().width;
    if (!width || !Number.isFinite(width) || width <= 0) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    const operation = part === "move" && event.shiftKey ? "create" : part;
    const anchor =
      operation === "start" || operation === "end" ? current[operation] : at;
    gesture.current = {
      pointer: event.pointerId,
      part: operation,
      anchor,
      clientX: event.clientX,
      width,
      original: current,
      owner: state,
      model: time,
      target: event.currentTarget,
    };
    setPreview({
      owner: state,
      model: time,
      range: brushRange(
        operation,
        current,
        anchor,
        anchor,
        extent,
        state.granularity,
      ),
    });
  };
  const update = (event: PointerEvent<HTMLButtonElement>, finish: boolean) => {
    const g = gesture.current;
    if (
      !g ||
      event.pointerId !== g.pointer ||
      g.owner !== state ||
      g.model !== time
    )
      return;
    const at = point(event, g);
    if (!validOwner(g) || at === null || !extent) {
      cancel();
      return;
    }
    const range = brushRange(
      g.part,
      g.original,
      g.anchor,
      at,
      extent,
      state.granularity,
    );
    if (finish) {
      gesture.current = null;
      setPreview(null);
      release(g);
      live.current.onChange({ type: "range", range });
    } else setPreview({ owner: state, model: time, range });
  };
  const keyboard = (
    part: "start" | "end" | "move",
    event: KeyboardEvent<HTMLButtonElement>,
  ) => {
    if (
      event.key === "Escape" &&
      live.current.state === state &&
      live.current.time === time
    ) {
      cancel();
      event.preventDefault();
      return;
    }
    if (
      !current ||
      !extent ||
      live.current.state !== state ||
      live.current.time !== time
    )
      return;
    const range = keyboardRange(
      part,
      current,
      event.key,
      extent,
      state.granularity,
    );
    if (range) {
      event.preventDefault();
      cancel();
      onChange({ type: "range", range });
    }
  };
  const handlers = (part: BrushPart) => ({
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) =>
      begin(part, event),
    onPointerMove: (event: PointerEvent<HTMLButtonElement>) =>
      update(event, false),
    onPointerUp: (event: PointerEvent<HTMLButtonElement>) =>
      update(event, true),
    onPointerCancel: (event: PointerEvent<HTMLButtonElement>) => {
      const g = gesture.current;
      if (
        g?.owner === state &&
        g.model === time &&
        g.pointer === event.pointerId
      )
        cancel();
    },
    onLostPointerCapture: (event: PointerEvent<HTMLButtonElement>) => {
      const g = gesture.current;
      if (
        g?.owner === state &&
        g.model === time &&
        g.pointer === event.pointerId
      )
        cancel();
    },
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      if (part !== "create") keyboard(part, event);
      else if (
        event.key === "Escape" &&
        live.current.state === state &&
        live.current.time === time
      )
        cancel();
    },
  });
  const percentage = (value: number) =>
    extent ? (100 * (value - extent.start)) / (extent.end - extent.start) : 0;
  // Fixed visual resolution: allocation never depends on elapsed days or sparse gaps.
  const bars = Array.from({ length: 48 }, () => 0);
  if (extent)
    for (const bucket of time.buckets) {
      const index = Math.min(
        47,
        Math.max(0, Math.floor((percentage(bucket.start) * 48) / 100)),
      );
      bars[index] += bucket.relationshipRecords;
    }
  const maximum = Math.max(1, ...bars);
  return (
    <div className="time-brush">
      <p id={`${id}-instructions`}>
        Drag background to create; drag range to move (Shift-drag replaces it);
        drag the top start grip or bottom end grip to resize. The middle row
        moves the range, including very short ranges. Arrow keys move each
        focused control by one {state.granularity} bucket; Home/End reach extent
        limits. Escape cancels a drag. Dates remain editable below.
      </p>
      <p>
        {extent
          ? `Brush extent UTC [${utcDate(extent.start)}, ${utcDate(extent.end)})`
          : "Brush unavailable: no compatible dated buckets or extent outside editable UTC years 0001–9999. Use UTC dates below."}
      </p>
      <div className="time-brush-track" ref={track}>
        <div className="time-brush-bars" aria-hidden="true">
          {bars.map((count, index) => (
            <span
              key={String(index)}
              style={{ height: `${(100 * count) / maximum}%` }}
            />
          ))}
        </div>
        <button
          type="button"
          className="time-brush-background"
          disabled={!extent}
          aria-label="Create time range over full brush extent"
          aria-describedby={`${id}-instructions`}
          {...handlers("create")}
          onClick={(event) => {
            if (
              event.detail === 0 &&
              extent &&
              live.current.state === state &&
              live.current.time === time
            )
              onChange({ type: "range", range: extent });
          }}
        />
        {active && current && extent && (
          <>
            <button
              type="button"
              className="time-brush-selection"
              style={{
                left: `${(percentage(current.start) + percentage(current.end)) / 2}%`,
                width: `${percentage(current.end) - percentage(current.start)}%`,
              }}
              aria-label={`Move UTC time range ${utcDate(current.start)} to ${utcDate(current.end)} exclusive`}
              aria-describedby={`${id}-instructions`}
              {...handlers("move")}
            />
            {(["start", "end"] as const).map((bound) => (
              <button
                type="button"
                role="slider"
                key={bound}
                className={`time-brush-handle time-brush-${bound}`}
                style={{ left: `${percentage(current[bound])}%` }}
                aria-label={
                  bound === "start"
                    ? "Time range start inclusive UTC"
                    : "Time range end exclusive UTC"
                }
                aria-valuemin={
                  bound === "end" ? current.start + 86_400_000 : extent.start
                }
                aria-valuemax={
                  bound === "start" ? current.end - 86_400_000 : extent.end
                }
                aria-valuenow={current[bound]}
                aria-valuetext={utcDate(current[bound])}
                aria-describedby={`${id}-instructions`}
                {...handlers(bound)}
              />
            ))}
          </>
        )}
      </div>
      <p aria-live="polite">
        {active
          ? `Selected UTC [${utcDate(active.start)}, ${utcDate(active.end)})${preview?.owner === state && preview.model === time ? " · preview; release to apply" : ""}`
          : "No time range applied. Create range selects the full extent with Enter or Space."}
      </p>
      <p>
        Overview bars combine nearby buckets into 48 equal time slices. Empty
        space is not evidence of no connection. Exact nonempty bucket counts
        follow below. Clear time range restores unknown and invalid records
        under current filters.
      </p>
    </div>
  );
}
