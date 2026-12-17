import type { Graph, GraphRelationship } from "../model";
import { type ProjectionFilter, projectLoadedGraph } from "../model/projection";

export type Granularity = "day" | "week" | "month" | "year";
export type Precision = "instant" | "day" | "month" | "year";
export interface TimeRange {
  readonly start: number;
  readonly end: number;
}
export type ClassifiedTime =
  | { readonly kind: "unknown" }
  | { readonly kind: "invalid" }
  | {
      readonly kind: "known";
      readonly precision: Precision;
      /** Precision envelope, never an inferred event date or active span. */
      readonly envelope: TimeRange;
    };

const freezeRange = (start: number, end: number): TimeRange =>
  Object.freeze({ start, end });
const unknown = Object.freeze({ kind: "unknown" } as const);
const invalid = Object.freeze({ kind: "invalid" } as const);
const dayMs = 86_400_000;
const granularities: readonly Granularity[] = Object.freeze([
  "day",
  "week",
  "month",
  "year",
]);

function utc(year: number, month = 1, day = 1): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  return date.getTime();
}

function validDate(year: number, month: number, day: number): boolean {
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1)
    return false;
  const date = new Date(utc(year, month, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** Strict scalar boundary: no coercion, local dates, epoch guesses or node fallback.
 * Numeric values mean four-digit calendar years only. Missing/null/empty is unknown.
 * Datetimes require seconds and a known explicit offset; leap seconds are invalid.
 */
export function classifyTime(value: unknown): ClassifiedTime {
  if (value === undefined || value === null || value === "") return unknown;
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 1000 || value > 9999)
      return invalid;
    return Object.freeze({
      kind: "known",
      precision: "year",
      envelope: freezeRange(utc(value), utc(value + 1)),
    });
  }
  if (typeof value !== "string") return invalid;
  const calendar = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(value);
  if (calendar) {
    const year = Number(calendar[1]);
    const month = Number(calendar[2] ?? 1);
    const day = Number(calendar[3] ?? 1);
    if (!validDate(year, month, day)) return invalid;
    const precision = calendar[3] ? "day" : calendar[2] ? "month" : "year";
    const start = utc(year, month, day);
    const end =
      precision === "year"
        ? utc(year + 1)
        : precision === "month"
          ? utc(year, month + 1)
          : start + dayMs;
    return Object.freeze({
      kind: "known",
      precision,
      envelope: freezeRange(start, end),
    });
  }
  const timestamp =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/.exec(
      value,
    );
  if (!timestamp) return invalid;
  const [, y, m, d, h, min, sec, , offset] = timestamp;
  if (
    !validDate(Number(y), Number(m), Number(d)) ||
    Number(h) > 23 ||
    Number(min) > 59 ||
    Number(sec) > 59 ||
    offset === "-00:00"
  )
    return invalid;
  if (
    offset !== "Z" &&
    (Number(offset.slice(1, 3)) > 23 || Number(offset.slice(4)) > 59)
  )
    return invalid;
  const start = Date.parse(value);
  if (!Number.isFinite(start)) return invalid;
  return Object.freeze({
    kind: "known",
    precision: "instant",
    envelope: freezeRange(start, start + 1),
  });
}

export function classifyRelationship(
  record: GraphRelationship,
  field: string,
): ClassifiedTime {
  return classifyTime(
    Object.hasOwn(record.properties, field)
      ? record.properties[field]
      : undefined,
  );
}

export function supportsGranularity(
  precision: Precision,
  granularity: Granularity,
): boolean {
  return (
    precision === "instant" ||
    precision === "day" ||
    granularity === "year" ||
    (precision === "month" && granularity === "month")
  );
}

function bucketStart(time: number, granularity: Granularity): number {
  const date = new Date(time);
  const day = utc(
    date.getUTCFullYear(),
    date.getUTCMonth() + 1,
    date.getUTCDate(),
  );
  if (granularity === "day") return day;
  if (granularity === "week") return day - ((date.getUTCDay() + 6) % 7) * dayMs;
  return utc(
    date.getUTCFullYear(),
    granularity === "year" ? 1 : date.getUTCMonth() + 1,
  );
}

export interface TimeRecordGroup {
  readonly recordIds: readonly string[];
  readonly endpointIds: readonly string[];
  readonly relationshipRecords: number;
  readonly uniqueNodes: number;
}

function group(records: readonly GraphRelationship[]): TimeRecordGroup {
  const recordIds = Object.freeze(records.map((r) => r.id).sort());
  const endpointIds = Object.freeze(
    [...new Set(records.flatMap((r) => [r.source, r.target]))].sort(),
  );
  return Object.freeze({
    recordIds,
    endpointIds,
    relationshipRecords: recordIds.length,
    uniqueNodes: endpointIds.length,
  });
}

export interface TimeBucket extends TimeRecordGroup {
  /** UTC calendar bucket boundary, not an asserted event timestamp. */
  readonly start: number;
  readonly end: number;
}
export interface TimeModel {
  readonly kind: "ready";
  readonly basis: "loaded-relationship-events";
  readonly timeZone: "UTC";
  readonly weekStartsOn: "Monday";
  readonly emptyBucketsImplyNoConnection: false;
  readonly field: string;
  readonly granularity: Granularity;
  readonly range: TimeRange | null;
  readonly supportedGranularities: readonly Granularity[];
  readonly buckets: readonly TimeBucket[];
  /** Canonical relationship IDs/counts for shared graph, table and evidence consumers.
   * Current non-time filters plus wholly contained envelopes, independent of buckets.
   * Clearing the range restores every candidate, including unknown/invalid time.
   * uniqueNodes counts distinct event endpoints, not all visible graph nodes.
   * Overlaps matching/lowerPrecision diagnostics; never add these groups together.
   */
  readonly rangeResults: TimeRecordGroup;
  /** Bucket-compatible range evidence; with no range restores all candidates.
   * With a range, matching/outside/unknown/invalid/lowerPrecision partition candidates.
   */
  readonly matching: TimeRecordGroup;
  readonly outside: TimeRecordGroup;
  readonly unknown: TimeRecordGroup;
  readonly invalid: TimeRecordGroup;
  readonly lowerPrecision: TimeRecordGroup;
  readonly candidates: TimeRecordGroup;
}

/** Pure derivative of a validated graph and existing filters. Never edits graph,
 * pins or selection. IDs remain opaque, parallel records and loops count once.
 * Only wholly contained precision envelopes enter rangeResults for [start,end); partial overlap
 * stays recoverable as lower precision. Clearing range restores all candidates.
 * Histogram is sparse and independent of range; mixed precision stays separate
 * at finer granularities. Supported choices mean at least one candidate supports it.
 * Changing granularity never rounds or moves the caller's range or rangeResults.
 * Buckets cover candidates regardless of range and exclude unsupported precision.
 * Each bucket counts a record once; rangeResults is not an additional histogram group.
 */
export function buildTimeModel(
  graph: Graph,
  options: {
    readonly field: string;
    readonly granularity: Granularity;
    readonly range?: TimeRange | null;
    readonly filter?: ProjectionFilter;
  },
): TimeModel | { readonly kind: "invalid-range" } {
  const range = options.range ?? null;
  if (
    range &&
    (!Number.isSafeInteger(range.start) ||
      !Number.isSafeInteger(range.end) ||
      range.start >= range.end ||
      Math.abs(range.start) > 8.64e15 ||
      Math.abs(range.end) > 8.64e15)
  )
    return Object.freeze({ kind: "invalid-range" });
  const candidates = projectLoadedGraph(
    { graph, scope: null },
    options.filter,
  ).relationships;
  const matching: GraphRelationship[] = [];
  const rangeResults: GraphRelationship[] = [];
  const outside: GraphRelationship[] = [];
  const missing: GraphRelationship[] = [];
  const bad: GraphRelationship[] = [];
  const lower: GraphRelationship[] = [];
  const bucketRecords = new Map<number, GraphRelationship[]>();
  const supported = new Set<Granularity>();
  for (const record of candidates) {
    const time = classifyRelationship(record, options.field);
    if (!range) {
      matching.push(record);
      rangeResults.push(record);
    }
    if (time.kind !== "known") {
      (time.kind === "unknown" ? missing : bad).push(record);
      continue;
    }
    for (const granularity of granularities) {
      if (supportsGranularity(time.precision, granularity))
        supported.add(granularity);
    }
    const coarse = !supportsGranularity(time.precision, options.granularity);
    if (!coarse) {
      const start = bucketStart(time.envelope.start, options.granularity);
      const bucket = bucketRecords.get(start) ?? [];
      bucket.push(record);
      bucketRecords.set(start, bucket);
    }
    const partial =
      range &&
      time.envelope.start < range.end &&
      time.envelope.end > range.start &&
      !(time.envelope.start >= range.start && time.envelope.end <= range.end);
    if (range) {
      if (time.envelope.start >= range.start && time.envelope.end <= range.end)
        rangeResults.push(record);
      if (time.envelope.end <= range.start || time.envelope.start >= range.end)
        outside.push(record);
      else if (coarse || partial) lower.push(record);
      else matching.push(record);
    } else if (coarse) lower.push(record);
  }
  const buckets = [...bucketRecords]
    .sort(([a], [b]) => a - b)
    .map(([start, records]) => {
      const date = new Date(start);
      const end =
        options.granularity === "day"
          ? start + dayMs
          : options.granularity === "week"
            ? start + 7 * dayMs
            : options.granularity === "month"
              ? utc(date.getUTCFullYear(), date.getUTCMonth() + 2)
              : utc(date.getUTCFullYear() + 1);
      return Object.freeze({ start, end, ...group(records) });
    });
  return Object.freeze({
    kind: "ready",
    basis: "loaded-relationship-events",
    timeZone: "UTC",
    weekStartsOn: "Monday",
    emptyBucketsImplyNoConnection: false,
    field: options.field,
    granularity: options.granularity,
    range: range ? freezeRange(range.start, range.end) : null,
    supportedGranularities: Object.freeze(
      granularities.filter((g) => supported.has(g)),
    ),
    buckets: Object.freeze(buckets),
    rangeResults: group(rangeResults),
    matching: group(matching),
    outside: group(outside),
    unknown: group(missing),
    invalid: group(bad),
    lowerPrecision: group(lower),
    candidates: group(candidates),
  });
}
