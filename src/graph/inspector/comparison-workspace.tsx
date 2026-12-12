"use client";

import { createContext, useContext } from "react";
import type { ComparisonResult } from "./comparison";

export interface ComparisonView {
  capture: () => void;
  restore: () => void;
}

export interface WorkspaceComparison {
  aId: string | null;
  bId: string | null;
  pick: (slot: "a" | "b", id: string) => void;
  evidence: ComparisonResult | null;
  registerView: (view: ComparisonView) => () => void;
}

export const ComparisonWorkspaceContext =
  createContext<WorkspaceComparison | null>(null);

export const useWorkspaceComparison = () =>
  useContext(ComparisonWorkspaceContext);

/** Exact identities from the same rows that supply panel counts and evidence. */
export function comparisonHighlights(evidence: ComparisonResult | null) {
  const nodes = new Map<string, "Shared" | "A only" | "B only">();
  const relationships = new Map<string, "Shared" | "A only" | "B only">();
  if (evidence?.status === "complete") {
    const neighbors = evidence.value.neighbors;
    for (const [label, rows] of [
      ["Shared", neighbors.common],
      ["A only", neighbors.aOnly],
      ["B only", neighbors.bOnly],
    ] as const) {
      for (const row of rows) {
        nodes.set(row.nodeId, label);
        for (const id of [...row.aRelationshipIds, ...row.bRelationshipIds])
          relationships.set(id, label);
      }
    }
  }
  return { nodes, relationships };
}
