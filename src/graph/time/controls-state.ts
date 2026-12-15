import type { Granularity, TimeRange } from "./model";
import { classifyTime } from "./model";

export interface TimeControlsState {
  readonly field: string | null;
  readonly granularity: Granularity;
  readonly start: string;
  readonly end: string;
  readonly range: TimeRange | null;
  readonly error: string | null;
}

export const emptyTimeControls: TimeControlsState = {
  field: null,
  granularity: "year",
  start: "",
  end: "",
  range: null,
  error: null,
};

export type TimeControlsAction =
  | { type: "field"; field: string | null }
  | { type: "granularity"; granularity: Granularity }
  | { type: "edit"; bound: "start" | "end"; value: string }
  | { type: "apply" }
  | { type: "range"; range: TimeRange }
  | { type: "clear" };

/** Draft text never becomes membership until both strict UTC dates validate. */
export function updateTimeControls(
  state: TimeControlsState,
  action: TimeControlsAction,
): TimeControlsState {
  if (action.type === "field")
    return { ...emptyTimeControls, field: action.field };
  if (action.type === "clear")
    return { ...state, start: "", end: "", range: null, error: null };
  if (action.type === "granularity")
    return { ...state, granularity: action.granularity };
  if (action.type === "edit")
    return { ...state, [action.bound]: action.value, error: null };
  if (action.type === "range") {
    const { start, end } = action.range;
    if (
      !Number.isFinite(new Date(start).getTime()) ||
      !Number.isFinite(new Date(end).getTime()) ||
      start >= end
    )
      return state;
    const date = (value: number) => new Date(value).toISOString().slice(0, 10);
    const startText = date(start);
    const endText = date(end);
    const checked = updateTimeControls(
      { ...state, start: startText, end: endText },
      { type: "apply" },
    );
    return checked.error ||
      checked.range?.start !== start ||
      checked.range.end !== end
      ? state
      : checked;
  }
  const start = classifyTime(state.start);
  const end = classifyTime(state.end);
  if (
    state.field === null ||
    start.kind !== "known" ||
    start.precision !== "day" ||
    end.kind !== "known" ||
    end.precision !== "day"
  )
    return {
      ...state,
      error: "Choose a field and enter both UTC dates as YYYY-MM-DD.",
    };
  if (start.envelope.start >= end.envelope.start)
    return {
      ...state,
      error: "End must be after start. Start is inclusive; end is exclusive.",
    };
  return {
    ...state,
    range: { start: start.envelope.start, end: end.envelope.start },
    error: null,
  };
}
