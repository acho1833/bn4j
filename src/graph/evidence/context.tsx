"use client";

import { createContext, useContext } from "react";
import type { Graph } from "../model";

/** Optional renderer adapter; no query client or network capability. */
export const EvidenceGraphContext = createContext<Graph | null>(null);
export const useEvidenceGraph = () => useContext(EvidenceGraphContext);
