import type { ComparisonOptions } from "./comparison";

/** IDs are exact node identities, including the empty string. */
export interface ComparisonPanelState extends ComparisonOptions {
  readonly aId: string | null;
  readonly bId: string | null;
  readonly differencesOnly: boolean;
}

export type ComparisonPanelAction =
  | {
      readonly type: "pick";
      readonly slot: "a" | "b";
      readonly id: string | null;
    }
  | { readonly type: "options"; readonly options: ComparisonOptions }
  | { readonly type: "differences"; readonly value: boolean }
  | { readonly type: "swap" }
  | { readonly type: "clear" };

/** Graph/results adapters can dispatch the same pick action as native controls. */
export function updateComparisonPanel(
  state: ComparisonPanelState,
  action: ComparisonPanelAction,
): ComparisonPanelState {
  switch (action.type) {
    case "pick":
      return action.slot === "a"
        ? { ...state, aId: action.id }
        : { ...state, bId: action.id };
    case "options":
      return {
        ...state,
        ...action.options,
        relationshipTypes: action.options.relationshipTypes,
      };
    case "differences":
      return { ...state, differencesOnly: action.value };
    case "swap":
      return { ...state, aId: state.bId, bId: state.aId };
    case "clear":
      return { ...state, aId: null, bId: null };
  }
}
