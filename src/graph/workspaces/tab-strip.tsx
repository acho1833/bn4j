"use client";

import { Button } from "@base-ui/react/button";
import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  adjacentTab,
  moveTab,
  type TabStripState,
  tabStatus,
  type WorkspaceController,
} from "./tab-strip-state";
import "./tab-strip.css";

export interface WorkspaceTabStripProps {
  readonly controller: Pick<
    WorkspaceController,
    "create" | "activate" | "edit" | "close" | "reorder" | "restoreActive"
  >;
  readonly state: TabStripState;
  /** Refresh metadata from the same controller immediately and after async actions.
   * Also refresh after external initialization, edits, saves or restores.
   */
  readonly onRefresh: () => void;
  readonly panelId?: string;
  readonly offline?: boolean;
}

/** Manual activation: arrows move focus; Enter/Space opens a tab. No effects read
 * storage or initialize the controller. Parent owns the single active graph panel.
 */
export function WorkspaceTabStrip({
  controller,
  state,
  onRefresh,
  panelId,
  offline = false,
}: WorkspaceTabStripProps) {
  const prefix = useId();
  const buttons = useRef(new Map<string, HTMLElement>());
  const renameInput = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(state.active);
  const [focusRequest, setFocusRequest] = useState<{
    key: string | null;
  } | null>(null);
  const [rename, setRename] = useState<{ key: string; value: string } | null>(
    null,
  );
  const [notice, setNotice] = useState("");
  const active = state.tabs.find((tab) => tab.key === state.active);
  const focus = (key: string) => {
    setFocused(key);
    setFocusRequest({ key });
  };
  useLayoutEffect(() => {
    if (!focusRequest) return;
    const key = focusRequest.key ?? state.active;
    const button = buttons.current.get(key);
    if (button) {
      button.focus();
      setFocused(key);
      button.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      setFocusRequest(null);
    }
  }, [focusRequest, state.active]);
  const renameKey = rename?.key;
  useLayoutEffect(() => {
    if (renameKey) {
      renameInput.current?.focus();
      renameInput.current?.select();
    }
  }, [renameKey]);

  const run = (action: () => void | Promise<void>) => {
    try {
      const pending = action();
      onRefresh();
      if (pending)
        void pending.then(onRefresh, () => {
          setNotice("Workspace action failed. Your drafts remain recoverable.");
          onRefresh();
        });
    } catch {
      setNotice("Workspace action failed. Your drafts remain recoverable.");
      onRefresh();
    }
  };
  const activate = (key: string) => {
    focus(key);
    run(() => controller.activate(key));
  };
  const close = (key: string) => {
    run(() => {
      controller.close(key);
      // The refresh callback provides the new active key; fallback is focused below.
    });
    setNotice(
      "Tab closed. Reopen it to recover its draft; no investigation was deleted.",
    );
    const remaining = state.open.filter((id) => id !== key);
    if (remaining.length)
      focus(
        key === state.active ? remaining[remaining.length - 1] : state.active,
      );
    else setFocusRequest({ key: null });
    run(() => controller.restoreActive());
  };
  const startRename = (key: string) => {
    const tab = state.tabs.find((item) => item.key === key);
    if (tab) setRename({ key, value: tab.name });
  };
  const reorder = (key: string, delta: -1 | 1) => {
    run(() => controller.reorder(moveTab(state.open, key, delta)));
    focus(key);
    setNotice("Tab order changed for this session.");
  };

  return (
    <section className="workspace-tabs" aria-label="Workspaces">
      <div className="workspace-tabs-row">
        <div
          className="workspace-tabs-list"
          role="tablist"
          aria-label="Open workspaces"
          aria-orientation="horizontal"
        >
          {state.open.map((key, index) => {
            const tab = state.tabs.find((item) => item.key === key);
            if (!tab) return null;
            return (
              <Button
                key={key}
                ref={(element) => {
                  if (element) buttons.current.set(key, element);
                  else buttons.current.delete(key);
                }}
                id={`${prefix}-tab-${index}`}
                role="tab"
                aria-selected={key === state.active}
                aria-controls={key === state.active ? panelId : undefined}
                tabIndex={
                  key ===
                  (state.open.includes(focused) ? focused : state.active)
                    ? 0
                    : -1
                }
                title={`${tab.name} · ${tabStatus(tab)}`}
                onFocus={() => setFocused(key)}
                onClick={() => activate(key)}
                onKeyDown={(event) => {
                  if (
                    event.altKey &&
                    event.shiftKey &&
                    (event.key === "ArrowLeft" || event.key === "ArrowRight")
                  ) {
                    event.preventDefault();
                    reorder(key, event.key === "ArrowLeft" ? -1 : 1);
                  } else if (
                    ["ArrowLeft", "ArrowRight", "Home", "End"].includes(
                      event.key,
                    )
                  ) {
                    event.preventDefault();
                    focus(adjacentTab(state.open, key, event.key));
                  } else if (event.key === "Delete") {
                    event.preventDefault();
                    close(key);
                  } else if (event.key === "F2") {
                    event.preventDefault();
                    startRename(key);
                  }
                }}
              >
                <span className="workspace-tab-name">{tab.name}</span>
                <span className="workspace-tab-state">{tabStatus(tab)}</span>
              </Button>
            );
          })}
        </div>
        <Button
          className="workspace-tabs-new"
          onClick={() =>
            run(() => {
              const key = controller.create();
              focus(key);
            })
          }
        >
          New workspace
        </Button>
      </div>
      <fieldset
        className="workspace-tabs-tools"
        aria-label="Active workspace actions"
      >
        <Button
          disabled={!active}
          onClick={() => active && startRename(active.key)}
        >
          Rename
        </Button>
        <Button
          disabled={state.open.indexOf(state.active) <= 0}
          onClick={() => reorder(state.active, -1)}
        >
          Move left
        </Button>
        <Button
          disabled={state.open.indexOf(state.active) === state.open.length - 1}
          onClick={() => reorder(state.active, 1)}
        >
          Move right
        </Button>
        <Button disabled={!active} onClick={() => close(state.active)}>
          Close tab
        </Button>
        <details>
          <summary>Reopen workspace ({state.closed.length})</summary>
          <ul>
            {state.closed.map((tab) => (
              <li key={tab.key}>
                <Button
                  onClick={(event) => {
                    event.currentTarget
                      .closest("details")
                      ?.removeAttribute("open");
                    activate(tab.key);
                  }}
                >
                  {tab.name}
                </Button>
              </li>
            ))}
          </ul>
          {!state.closed.length && <p>No closed workspaces.</p>}
        </details>
        {offline && <span>Offline · no automatic reconnect</span>}
      </fieldset>
      {rename && (
        <form
          className="workspace-tabs-rename"
          onSubmit={(event) => {
            event.preventDefault();
            if (!rename.value.trim() || rename.value.length > 200) {
              setNotice("Use a name from 1 to 200 characters.");
              return;
            }
            run(() => controller.edit(rename.key, { name: rename.value }));
            focus(rename.key);
            setRename(null);
          }}
        >
          <label>
            Workspace name{" "}
            <input
              ref={renameInput}
              value={rename.value}
              maxLength={200}
              onChange={(event) =>
                setRename({ ...rename, value: event.target.value })
              }
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  focus(rename.key);
                  setRename(null);
                }
              }}
            />
          </label>
          <Button type="submit">Apply name</Button>
          <Button
            type="button"
            onClick={() => {
              focus(rename.key);
              setRename(null);
            }}
          >
            Cancel
          </Button>
        </form>
      )}
      <p className="workspace-tabs-help">
        Arrows, Home and End move focus. Enter opens. F2 renames. Delete closes.
        Alt+Shift+Arrow moves a tab. Closed drafts remain available in this
        session.
      </p>
      <p role="status" aria-live="polite">
        {state.failure
          ? `Workspace ${state.failure}. Existing drafts are preserved.`
          : notice}
      </p>
    </section>
  );
}
