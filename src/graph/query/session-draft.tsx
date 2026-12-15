"use client";

import { useId, useRef, useState } from "react";
import type { HistoryContext } from "./history";
import {
  type InertQueryDraft,
  SessionControls,
  type SessionHistory,
} from "./session-controls";
import styles from "./session-draft.module.css";

/** Keep values in the owning tab's session state. Never persist or execute them.
 * Use opaque identities, including a new identity for a replaced source. */
export interface SessionDraftValue {
  readonly context: HistoryContext;
  readonly text: string;
}

export interface SessionDraftProps {
  session: SessionHistory;
  context: HistoryContext;
  value: SessionDraftValue;
  /** Replace the value for next.context only; do not run or log its text. */
  onChange: (next: SessionDraftValue) => void;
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

/** A controlled, inert editor. Nonempty text always requires discard consent.
 * Parent retains each scope's value so switching tabs cannot erase its draft. */
export function SessionDraft({
  session,
  context,
  value,
  onChange,
}: SessionDraftProps) {
  const id = useId();
  const [pending, setPending] = useState<{
    value: SessionDraftValue;
    session: SessionHistory;
    text: string;
  } | null>(null);
  const current = useRef<object | null>(null);
  const token = {};
  current.current = token;
  const active = () => current.current === token;
  const scoped = sameContext(context, value.context);
  const text = scoped ? value.text : "";
  const confirmation =
    pending?.value === value && pending.session === session && scoped
      ? pending
      : null;
  // Invalidate pending consent when parent edits, switches context or session.
  if (pending && !confirmation) setPending(null);

  function change(next: string) {
    if (!active() || !scoped) return;
    setPending(null);
    onChange({ context, text: next });
  }
  function request(next: string) {
    if (!active() || !scoped) return;
    if (text.length) setPending({ value, session, text: next });
    else change(next);
  }
  function restore(draft: InertQueryDraft) {
    // A name-only favorite cannot replace text with an empty draft.
    if (draft.queryText !== null) request(draft.queryText);
  }
  return (
    <section className={styles.editor} aria-label="Session-only query draft">
      <label htmlFor={`${id}-text`}>Query draft (session only)</label>
      <p id={`${id}-help`}>
        Text may contain sensitive literals. Kept only in this tab and source's
        session. Parameters are excluded. Editing or restoring never runs a
        query.
      </p>
      <textarea
        id={`${id}-text`}
        aria-describedby={`${id}-help`}
        value={text}
        disabled={!scoped}
        onChange={(event) => change(event.target.value)}
        spellCheck={false}
        autoComplete="off"
      />
      <button type="button" disabled={!text.length} onClick={() => request("")}>
        Clear draft
      </button>
      {confirmation && (
        <section aria-label="Discard unsaved draft confirmation">
          <p role="status">
            Discard the current unsaved text? This cannot be undone.
          </p>
          <button type="button" onClick={() => change(confirmation.text)}>
            Discard unsaved text
          </button>
          <button
            type="button"
            onClick={() => {
              if (active()) setPending(null);
            }}
          >
            Cancel discard
          </button>
        </section>
      )}
      <SessionControls
        session={session}
        context={context}
        draftText={scoped ? text : undefined}
        onRestoreDraft={restore}
      />
    </section>
  );
}
