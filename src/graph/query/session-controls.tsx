"use client";

import { useId, useRef, useState } from "react";
import {
  type createSessionHistory,
  type FavoritePreview,
  type HistoryContext,
  historyLimits,
} from "./history";
import styles from "./session-controls.module.css";

export type SessionHistory = ReturnType<typeof createSessionHistory>;
export type InertQueryDraft = NonNullable<
  ReturnType<SessionHistory["restoreFavorite"]>
>;

export interface SessionControlsProps {
  session: SessionHistory;
  context: HistoryContext;
  /** Optional current draft, never captured automatically. No parameters. */
  draftText?: string;
  /** Caller must preserve this as a draft requiring fresh parameter input. */
  onRestoreDraft: (draft: InertQueryDraft) => void;
}

function sameContext(a: HistoryContext, b: HistoryContext) {
  return (
    a.tab === b.tab &&
    (a.source.kind === "live" && b.source.kind === "live"
      ? a.source.connection === b.source.connection &&
        a.source.database === b.source.database
      : a.source.kind === "offline" &&
        b.source.kind === "offline" &&
        a.source.snapshot === b.source.snapshot)
  );
}

function initial(session: SessionHistory, context: HistoryContext) {
  return {
    session,
    context,
    search: "",
    name: "",
    includeText: false,
    preview: null as FavoritePreview | null,
    message: "",
  };
}

/** Session-only controls. Parent rerenders when it explicitly updates the model. */
export function SessionControls({
  session,
  context,
  draftText,
  onRestoreDraft,
}: SessionControlsProps) {
  const [state, setState] = useState(() => initial(session, context));
  const searchInput = useRef<HTMLInputElement>(null);
  const prefix = useId();
  // Reset transient fields before rendering another connection/tab/snapshot.
  if (state.session !== session || !sameContext(state.context, context)) {
    setState(initial(session, context));
    return null;
  }
  const update = (patch: Partial<typeof state>) =>
    setState((current) => ({ ...current, ...patch }));
  const history = session.searchHistory(context, state.search);
  // Search visible names only: hidden query literals must not leak through matches.
  const favorites = session
    .searchFavorites(context)
    .filter((item) =>
      item.name.toLowerCase().includes(state.search.toLowerCase()),
    );
  function clear(kind: "history" | "favorites") {
    if (kind === "history") session.clearHistory(context);
    else session.clearFavorites(context);
    update({
      message: `${kind === "history" ? "History" : "Favorites"} cleared for this context.`,
    });
    searchInput.current?.focus();
  }
  return (
    <section
      className={styles.panel}
      aria-label="Session history and favorites"
    >
      <h2>History and favorites</h2>
      <p>
        Session only ·{" "}
        {context.source.kind === "offline"
          ? "Offline snapshot"
          : "Live connection"}{" "}
        · Current tab and source only.
      </p>
      <p>
        Query text stays hidden in lists. Parameters are never saved. Restoring
        a favorite only fills a draft and never runs it.
      </p>
      <label htmlFor={`${prefix}-search`}>
        Search history metadata and favorite names
      </label>
      <input
        ref={searchInput}
        id={`${prefix}-search`}
        type="search"
        maxLength={historyLimits.search}
        value={state.search}
        onChange={(event) => update({ search: event.target.value })}
      />
      <div className={styles.heading}>
        <h3>History</h3>
        <button
          type="button"
          disabled={!session.searchHistory(context).length}
          onClick={() => clear("history")}
        >
          Clear history
        </button>
      </div>
      <p>
        Metadata only; query text cannot be restored from history. Up to{" "}
        {historyLimits.perContext} entries per context.
      </p>
      {history.length ? (
        <ul>
          {history.map((entry) => (
            <li key={entry.id}>
              {entry.operation} · {entry.status} · Timestamp {entry.at}
              {entry.rows === undefined ? "" : ` · ${entry.rows} rows`}
            </li>
          ))}
        </ul>
      ) : (
        <p>No matching history.</p>
      )}
      <div className={styles.heading}>
        <h3>Favorites</h3>
        <button
          type="button"
          disabled={!session.searchFavorites(context).length}
          onClick={() => clear("favorites")}
        >
          Clear favorites
        </button>
      </div>
      {favorites.length ? (
        <ul>
          {favorites.map((favorite) => (
            <li key={favorite.id} className={styles.favorite}>
              <span>{favorite.name}</span>
              <span>
                {favorite.queryText === null
                  ? "No query text saved"
                  : "Query text hidden"}
              </span>
              <button
                type="button"
                aria-label={`Restore ${favorite.name} as draft`}
                onClick={() => {
                  const draft = session.restoreFavorite(context, favorite.id);
                  if (draft) {
                    onRestoreDraft(draft);
                    update({
                      message:
                        "Draft restored. Enter parameters before any explicit execution.",
                    });
                  } else
                    update({ message: "Favorite is no longer available." });
                }}
              >
                Restore as draft
              </button>
              <button
                type="button"
                aria-label={`Remove ${favorite.name}`}
                onClick={() => {
                  session.deleteFavorite(context, favorite.id);
                  update({ message: "Favorite removed." });
                  searchInput.current?.focus();
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p>No matching favorites.</p>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const result = session.previewFavorite(context, {
            name: state.name,
            includeQueryText: state.includeText,
            ...(state.includeText ? { queryText: draftText } : {}),
          });
          update(
            result.ok
              ? {
                  preview: result.value,
                  message: "Review the exact content before saving.",
                }
              : {
                  preview: null,
                  message:
                    "Cannot preview: enter a valid name and available draft within session limits.",
                },
          );
        }}
      >
        <label htmlFor={`${prefix}-name`}>Favorite name</label>
        <input
          id={`${prefix}-name`}
          required
          maxLength={historyLimits.name}
          value={state.name}
          onChange={(event) =>
            update({ name: event.target.value, preview: null })
          }
        />
        <label className={styles.choice}>
          <input
            type="checkbox"
            checked={state.includeText}
            disabled={draftText === undefined}
            onChange={(event) =>
              update({ includeText: event.target.checked, preview: null })
            }
          />
          Include current query text (may contain sensitive literals)
        </label>
        <button type="submit">Preview favorite</button>
      </form>
      {state.preview && (
        <section className={styles.preview} aria-label="Favorite preview">
          <h3>Review favorite</h3>
          <p>Name: {state.preview.name}</p>
          <p>
            Current tab and{" "}
            {state.preview.context.source.kind === "offline"
              ? "offline snapshot"
              : "live connection"}
            . Session only. Parameters omitted.
          </p>
          {state.preview.queryText === null ? (
            <p>Query text omitted.</p>
          ) : (
            <pre>{state.preview.queryText}</pre>
          )}
          <button
            type="button"
            onClick={() => {
              const result = session.saveFavorite(
                context,
                state.preview as FavoritePreview,
              );
              update(
                result.ok
                  ? {
                      name: "",
                      includeText: false,
                      preview: null,
                      message: "Favorite saved for this session.",
                    }
                  : {
                      preview: null,
                      message:
                        "Favorite not saved: session limit or expired preview. Review again.",
                    },
              );
            }}
          >
            Save session favorite
          </button>
          <button
            type="button"
            onClick={() =>
              update({ preview: null, message: "Preview cancelled." })
            }
          >
            Cancel preview
          </button>
        </section>
      )}
      <p role="status">{state.message}</p>
    </section>
  );
}
