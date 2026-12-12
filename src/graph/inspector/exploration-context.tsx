"use client";

import { createContext, type ReactNode, useContext, useState } from "react";
import type { Graph } from "../model";

export interface ExplorationHighlight {
  graph: Graph;
  nodeIds: readonly string[];
  relationshipIds: readonly string[];
}
interface ExplorationScene {
  highlight: ExplorationHighlight | null;
  setHighlight: (value: ExplorationHighlight | null) => void;
  restore: number;
  restoreCamera: () => void;
}
const Context = createContext<ExplorationScene | null>(null);
export const useExplorationScene = () => useContext(Context);
export function ExplorationProvider({ children }: { children: ReactNode }) {
  const [highlight, setHighlight] = useState<ExplorationHighlight | null>(null);
  const [restore, setRestore] = useState(0);
  return (
    <Context.Provider
      value={{
        highlight,
        setHighlight,
        restore,
        restoreCamera: () => setRestore((value) => value + 1),
      }}
    >
      {children}
    </Context.Provider>
  );
}
