"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "../../components/ui/button";
import {
  type Connect,
  changeScheme,
  createConnection,
  parseEndpoint,
  type Scheme,
  schemes,
} from "./connection";
import styles from "./connection-panel.module.css";

export interface ConnectionPanelProps {
  connect: Connect;
  recentEndpoints?: readonly string[];
  onOpenSynthetic: () => void;
}

/** Isolated form. No route, storage, driver, or network implementation. */
export function ConnectionPanel({
  connect,
  recentEndpoints = [],
  onOpenSynthetic,
}: ConnectionPanelProps) {
  const id = useId();
  const connection = useMemo(() => createConnection(connect), [connect]);
  const state = useSyncExternalStore(
    connection.subscribe,
    connection.getState,
    connection.getState,
  );
  const [endpoint, setEndpoint] = useState("");
  const [username, setUsername] = useState("");
  const [revealed, setRevealed] = useState(false);
  const endpointRef = useRef<HTMLInputElement>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const connectRef = useRef<HTMLButtonElement>(null);
  const pending = state.status === "pending";
  const recent = [
    ...new Set(
      recentEndpoints
        .map(parseEndpoint)
        .filter((value): value is string => value !== null),
    ),
  ];
  const scheme =
    schemes.find((value) =>
      endpoint.trim().toLowerCase().startsWith(`${value}://`),
    ) ?? "neo4j";
  const clearPassword = () => {
    if (passwordRef.current) passwordRef.current.value = "";
    setRevealed(false);
  };
  useEffect(
    () => () => {
      connection.cancel(false);
    },
    [connection],
  );
  useEffect(() => {
    if (state.focus) {
      const refs = {
        endpoint: endpointRef,
        username: usernameRef,
        password: passwordRef,
        connect: connectRef,
      };
      refs[state.focus].current?.focus();
    }
  }, [state]);

  return (
    <section className={styles.panel} aria-labelledby={`${id}-title`}>
      <span className={styles.eyebrow}>BN4J / CONNECTION</span>
      <h2 id={`${id}-title`}>Connect to your graph</h2>
      <p className={styles.intro}>
        Start with a connection URL, or explore a synthetic workspace.
      </p>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (pending) return;
          const password = passwordRef.current?.value ?? "";
          clearPassword();
          void connection.submit(endpoint, username, password);
        }}
      >
        <label htmlFor={`${id}-endpoint`}>Connect URL</label>
        <input
          ref={endpointRef}
          id={`${id}-endpoint`}
          type="text"
          value={endpoint}
          disabled={pending}
          onChange={(event) => setEndpoint(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="none"
          placeholder="neo4j+s://graph.example:7687"
          aria-invalid={
            state.status === "invalid" && state.focus === "endpoint"
          }
          aria-describedby={`${id}-url-help ${id}-status`}
        />
        <p id={`${id}-url-help`} className={styles.help}>
          Paste a full URL. TLS and explicit ports are preserved.
        </p>
        <div className={styles.options}>
          <label>
            Scheme
            <select
              aria-label="Connection scheme"
              value={scheme}
              disabled={pending}
              onChange={(event) =>
                setEndpoint(
                  changeScheme(endpoint, event.target.value as Scheme),
                )
              }
            >
              {schemes.map((value) => (
                <option key={value} value={value}>
                  {value}://
                </option>
              ))}
            </select>
          </label>
          {recent.length > 0 && (
            <label>
              Recent endpoint
              <select
                aria-label="Recent endpoint"
                value=""
                disabled={pending}
                onChange={(event) => {
                  setEndpoint(event.target.value);
                  endpointRef.current?.focus();
                }}
              >
                <option value="">Choose endpoint…</option>
                {recent.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <label htmlFor={`${id}-username`}>Username</label>
        <input
          ref={usernameRef}
          id={`${id}-username`}
          type="text"
          value={username}
          disabled={pending}
          onChange={(event) => setUsername(event.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={
            state.status === "invalid" && state.focus === "username"
          }
          aria-describedby={`${id}-status`}
        />
        <label htmlFor={`${id}-password`}>Password</label>
        <div className={styles.password}>
          <input
            ref={passwordRef}
            id={`${id}-password`}
            type={revealed ? "text" : "password"}
            disabled={pending}
            autoComplete="off"
            aria-describedby={`${id}-password-help ${id}-status`}
            aria-invalid={
              state.status === "invalid" && state.focus === "password"
            }
          />
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            aria-label={revealed ? "Hide password" : "Show password"}
            aria-pressed={revealed}
            aria-controls={`${id}-password`}
            onClick={() => setRevealed(!revealed)}
          >
            {revealed ? "Hide" : "Show"}
          </Button>
        </div>
        <p id={`${id}-password-help`} className={styles.help}>
          Password is cleared when you submit or cancel.
        </p>
        <div className={styles.actions}>
          <Button ref={connectRef} type="submit" disabled={pending}>
            {pending ? "Connecting…" : "Connect"}
          </Button>
          {pending && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                clearPassword();
                connection.cancel();
              }}
            >
              Cancel
            </Button>
          )}
        </div>
        <p
          id={`${id}-status`}
          className={styles.status}
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {state.message}
        </p>
      </form>
      <div className={styles.synthetic}>
        <span>No database needed</span>
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={() => {
            clearPassword();
            onOpenSynthetic();
          }}
        >
          Open synthetic workspace
        </Button>
      </div>
    </section>
  );
}
