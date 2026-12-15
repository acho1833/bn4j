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
    const delta = clamp(
      floorBoundary(point, size) - floorBoundary(anchor, size),
      extent.start - original.start,
      extent.end - original.end,
    );
    return { start: original.start + delta, end: original.end + delta };
  }
  if (part === "start")
    return {
      start: Math.min(floor(point), original.end - day),
      end: original.end,
    };
  return {
    start: original.start,
    end: Math.max(
      floorBoundary(point, size) === point
        ? clamp(point, extent.start, extent.end)
        : ceil(point),
      original.start + day,
    ),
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
          : nextBoundary(original.start, size, direction) -
            floorBoundary(original.start, size);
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
