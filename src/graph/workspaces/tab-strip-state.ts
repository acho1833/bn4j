import type { createWorkspaceController, Investigation } from "./controller";

export type WorkspaceController = ReturnType<typeof createWorkspaceController>;
export type TabSummary = Pick<
  Investigation,
  "key" | "name" | "dirty" | "status" | "source" | "savedAt" | "stale"
>;
export interface TabStripState {
  readonly active: string;
  readonly open: readonly string[];
  readonly tabs: readonly TabSummary[];
  readonly closed: readonly { key: string; name: string }[];
  readonly failure: ReturnType<WorkspaceController["getState"]>["failure"];
}

/** Project once at the integration refresh boundary, never during strip render.
 * No graph, query draft, credentials or snapshot is retained by this view model.
 */
export function readTabStripState(
  controller: WorkspaceController,
): TabStripState {
  const state = controller.getState();
  const tabs = state.tabs.map(
    ({ key, name, dirty, status, source, savedAt, stale }) => ({
      key,
      name,
      dirty,
      status,
      source,
      savedAt,
      stale,
    }),
  );
  const closed = tabs
    .filter((tab) => !state.open.includes(tab.key))
    .map(({ key, name }) => ({ key, name }));
  for (const tab of state.catalog.tabs) {
    if (!tabs.some((draft) => draft.key === tab.id))
      closed.push({ key: tab.id, name: tab.name });
  }
  return {
    active: state.active,
    open: state.open,
    tabs,
    closed,
    failure: state.failure,
  };
}

export function adjacentTab(
  keys: readonly string[],
  key: string,
  command: string,
): string {
  const index = keys.indexOf(key);
  if (!keys.length || index < 0) return key;
  if (command === "Home") return keys[0];
  if (command === "End") return keys[keys.length - 1];
  if (command === "ArrowRight") return keys[(index + 1) % keys.length];
  if (command === "ArrowLeft")
    return keys[(index - 1 + keys.length) % keys.length];
  return key;
}

export function moveTab(
  keys: readonly string[],
  key: string,
  delta: -1 | 1,
): string[] {
  const next = [...keys];
  const index = next.indexOf(key);
  const target = index + delta;
  if (index >= 0 && target >= 0 && target < next.length) {
    [next[index], next[target]] = [next[target], next[index]];
  }
  return next;
}

export function tabStatus(tab: TabSummary): string {
  return [
    tab.dirty ? "Unsaved edits" : tab.status === "ready" ? "Saved" : null,
    tab.status === "ready" ? null : tab.status,
    tab.source === "sample"
      ? "Sample"
      : tab.source === "offline"
        ? "Offline snapshot"
        : tab.source,
    tab.stale ? "Stale" : null,
    tab.savedAt === null
      ? "Saved time unknown"
      : `Last saved ${new Date(tab.savedAt).toISOString()} (device time)`,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function activeInvestigationStatus(state: TabStripState): string {
  const tab = state.tabs.find((tab) => tab.key === state.active);
  if (!tab) return "Workspace unavailable. Open a new workspace.";
  const action =
    state.failure === "approval"
      ? "Explicitly include supported sample filters or clear local filters to save. Live data cannot be saved here."
      : state.failure === "conflict" || tab.status === "conflict"
        ? "Save conflict. Keep this tab open to preserve edits; reopen the saved investigation in a new session to compare."
        : state.failure === "busy"
          ? "Wait for the current action, then save again."
          : state.failure || tab.status === "failed"
            ? "Workspace action failed. Keep this tab open to preserve edits; retry the action when storage is available."
            : tab.status === "loading"
              ? "Loading saved investigation. No live read or reconnect."
              : tab.dirty
                ? "Save sample to preserve supported changes. Draft text remains in this session only."
                : tab.stale
                  ? "Restored snapshot; no live read or reconnect."
                  : "Saved sample; no live read or reconnect.";
  return `${tab.name} · ${tabStatus(tab)}. ${action}`;
}
