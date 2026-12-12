"use client";

import { useState } from "react";
import { WorkspaceScene } from "../view/workspace-scene";
import { explorationExample } from "./exploration-example";
import type { EntitySelection } from "./selection";
import { GraphWorkspace } from "./workspace";

export function ExplorationExampleWorkspace({
  theme = "dark",
}: {
  theme?: "light" | "dark";
} = {}) {
  const [selection, setSelection] = useState<EntitySelection | null>({
    kind: "node",
    id: "A",
  });
  return (
    <section aria-label="Built-in route example">
      <p>
        Separate synthetic example · A → B → D and A → C → D form a diamond. Two
        parallel A → B records remain distinct. All types includes the direct A
        → D shortcut; choose ROUTE to compare two-hop paths. RETURN is D → A.
        The isolate has no connections. Close this example to return to your
        loaded graph, camera and selection.
      </p>
      <GraphWorkspace
        graph={explorationExample}
        selection={selection}
        onSelectionChange={setSelection}
        provenance="Built-in route example · synthetic, complete fixture only"
        offerExample={false}
        idPrefix="route-example-"
        theme={theme}
      >
        <WorkspaceScene
          graph={explorationExample}
          selection={selection}
          onSelectionChange={setSelection}
          theme={theme}
          idPrefix="route-example-"
        />
      </GraphWorkspace>
    </section>
  );
}
