"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { EntitySelection } from "../graph/inspector/selection";
import { GraphWorkspace } from "../graph/inspector/workspace";
import { emptyGraph, type Graph } from "../graph/model";
import { WorkspaceScene } from "../graph/view/workspace-scene";
import "../graph/view/workspace.css";

export function SampleWorkspace({ sample }: { sample: Graph }) {
  const [selection, setSelection] = useState<EntitySelection | null>(null);
  const [empty, setEmpty] = useState(false);
  const [theme, setTheme] = useState<"light" | "dark">("dark");
  const graph = empty ? emptyGraph : sample;
  return (
    <main className="workspace" data-theme={theme}>
      <header className="topbar">
        <a href="#main-workspace" className="brand">
          <span className="brand-mark" aria-hidden="true">
            b<span>4</span>
          </span>
          BN4J
          <span className="brand-divider" />
          Workspace
        </a>
        <div className="topbar-actions">
          <span className="sample-badge">SAMPLE WORKSPACE</span>
          <Button
            variant="outline"
            type="button"
            className="theme-button"
            onClick={() => setTheme(theme === "light" ? "dark" : "light")}
          >
            {theme === "light" ? "Dark theme" : "Light theme"}
          </Button>
        </div>
      </header>
      <section
        id="main-workspace"
        className="query-summary"
        aria-label="Sample query summary"
      >
        <div className="query-label">
          <span className="query-dot" />
          <strong>{empty ? "Empty result" : "People & connections"}</strong>
          <span className="muted">Built-in model fixture</span>
        </div>
        <div className="query-counts" aria-live="polite">
          <span>
            <strong>{graph.nodes.length}</strong> nodes
          </span>
          <span>
            <strong>{graph.relationships.length}</strong> relationships
          </span>
        </div>
        <Button
          variant="outline"
          type="button"
          className="secondary-button"
          onClick={() => {
            setEmpty(!empty);
            setSelection(null);
          }}
        >
          {empty ? "Load sample" : "Show empty result"}
        </Button>
      </section>
      <GraphWorkspace
        graph={graph}
        selection={selection}
        onSelectionChange={setSelection}
      >
        <WorkspaceScene
          graph={graph}
          selection={selection}
          onSelectionChange={setSelection}
          theme={theme}
        />
      </GraphWorkspace>
      <footer className="workspace-footer">
        <span>Built for curiosity.</span>
        <span>Sample workspace · Read-only fixture</span>
      </footer>
    </main>
  );
}
