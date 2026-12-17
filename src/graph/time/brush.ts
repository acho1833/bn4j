import type { Granularity, TimeRange } from "./model";

const day = 86_400_000;
export const utcDate = (value: number) =>
  new Date(value).toISOString().slice(0, 10);
export type BrushPart = "create" | "move" | "start" | "end";

/** Constant-space UTC calendar arithmetic, including omitted histogram gaps. */
export function floorBoundary(value: number, size: Granularity): number {
  const date = new Date(value);
  date.setUTCHours(0, 0, 0, 0);
  if (size === "week")
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  if (size === "month" || size === "year") date.setUTCDate(1);
  if (size === "year") date.setUTCMonth(0);
  return date.getTime();
}

export function nextBoundary(
  value: number,
  size: Granularity,
  direction = 1,
): number {
  const date = new Date(floorBoundary(value, size));
  if (size === "year") date.setUTCFullYear(date.getUTCFullYear() + direction);
  else if (size === "month") date.setUTCMonth(date.getUTCMonth() + direction);
  else
    date.setUTCDate(date.getUTCDate() + direction * (size === "week" ? 7 : 1));
  return date.getTime();
}

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

function moveStart(
  value: number,
  size: Granularity,
  direction: number,
): number {
  if (size !== "month" && size !== "year")
    return value + direction * (size === "week" ? 7 : 1) * day;
  const date = new Date(value);
  const originalDay = date.getUTCDate();
  // Set the day first so native calendar overflow cannot skip the target bucket.
  date.setUTCDate(1);
  if (size === "month") date.setUTCMonth(date.getUTCMonth() + direction);
  else date.setUTCFullYear(date.getUTCFullYear() + direction);
  const last = new Date(date);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  date.setUTCDate(Math.min(originalDay, last.getUTCDate()));
  return date.getTime();
}

export function brushPoint(
  x: number,
  left: number,
  width: number,
  extent: TimeRange,
): number {
  return (
    extent.start +
    clamp(width > 0 ? (x - left) / width : 0, 0, 1) *
      (extent.end - extent.start)
  );
}

export function brushRange(
  part: BrushPart,
  original: TimeRange,
  anchor: number,
  point: number,
  extent: TimeRange,
  size: Granularity,
): TimeRange {
  if (part !== "create" && anchor === point) return original;
  const floor = (value: number) =>
    clamp(floorBoundary(value, size), extent.start, extent.end);
  const ceil = (value: number) =>
    clamp(nextBoundary(value, size), extent.start, extent.end);
  if (part === "create")
    return {
      start: floor(Math.min(anchor, point, extent.end - 1)),
      end: ceil(Math.max(anchor, point)),
    };
  if (part === "move") {
    let displacement = floorBoundary(point, size) - floorBoundary(anchor, size);
    // A range contained in one calendar bucket follows the same clamped
    // calendar move as the keyboard. Boundary durations alone lose month-end
    // days. Spanning ranges retain their existing manual grip displacement.
    if (
      (size === "month" || size === "year") &&
      original.end <= nextBoundary(original.start, size)
    ) {
      // The minimum-width move grip can extend beyond the selected interval.
      // Rebase such grabs to its contained center, retaining pointer travel;
      // otherwise the padded origin adds an unrelated calendar bucket step.
      const grip =
        anchor >= original.start && anchor < original.end
          ? anchor
          : original.start + (original.end - original.start) / 2;
      const from = new Date(grip);
      const to = new Date(grip + point - anchor);
      const years = to.getUTCFullYear() - from.getUTCFullYear();
      const steps =
        size === "year"
          ? years
          : years * 12 + to.getUTCMonth() - from.getUTCMonth();
      displacement = moveStart(original.start, size, steps) - original.start;
    }
    const delta = clamp(
      displacement,
      extent.start - original.start,
      extent.end - original.end,
    );
    return { start: original.start + delta, end: original.end + delta };
  }
  // Pointer grips need not coincide with a boundary. Snap displacement from
  // the original edge, retaining its manual offset within a calendar bucket.
  // Non-pointer callers may supply an anchor outside the extent; treat that
  // sentinel as a grip at the original edge.
  const grip =
    anchor >= extent.start && anchor <= extent.end ? anchor : original[part];
  const boundary = (value: number) =>
    part === "start" || floorBoundary(value, size) === value
      ? floorBoundary(value, size)
      : nextBoundary(value, size);
  const displaced =
    original[part] +
    boundary(original[part] + point - grip) -
    boundary(original[part]);
  if (part === "start")
    return {
      start: clamp(displaced, extent.start, original.end - day),
      end: original.end,
    };
  return {
    start: original.start,
    end: clamp(displaced, original.start + day, extent.end),
  };
}

export function keyboardRange(
  part: Exclude<BrushPart, "create">,
  original: TimeRange,
  key: string,
  extent: TimeRange,
  size: Granularity,
): TimeRange | null {
  const direction =
    key === "ArrowLeft" || key === "ArrowDown"
      ? -1
      : key === "ArrowRight" || key === "ArrowUp"
        ? 1
        : 0;
  if (!direction && key !== "Home" && key !== "End") return null;
  if (part === "move") {
    const delta =
      key === "Home"
        ? extent.start - original.start
        : key === "End"
          ? extent.end - original.end
          : moveStart(original.start, size, direction) - original.start;
    const bounded = clamp(
      delta,
      extent.start - original.start,
      extent.end - original.end,
    );
    return { start: original.start + bounded, end: original.end + bounded };
  }
  const current = original[part];
  const target =
    key === "Home"
      ? extent.start
      : key === "End"
        ? extent.end
        : direction < 0 && current !== floorBoundary(current, size)
          ? floorBoundary(current, size)
          : nextBoundary(current, size, direction);
  return part === "start"
    ? {
        start: clamp(target, extent.start, original.end - day),
        end: original.end,
      }
    : {
        start: original.start,
        end: clamp(target, original.start + day, extent.end),
      };
}
