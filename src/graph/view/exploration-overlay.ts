import type { PositionedNode, Viewport } from "../geometry";
import type { ExplorationHighlight } from "../inspector/exploration-context";
import type { Graph } from "../model";
import { edgePaths } from "./scene";

/** Extra stroke only: preserves original arrowheads, labels, geometry and positions. */
export function paintExploration(
  context: CanvasRenderingContext2D,
  graph: Graph,
  nodes: readonly PositionedNode[],
  camera: Viewport,
  highlight: ExplorationHighlight | null,
  accent: string,
) {
  if (!highlight || highlight.graph !== graph) return;
  const edgeIds = new Set(highlight.relationshipIds);
  const nodeIds = new Set(highlight.nodeIds);
  context.save();
  context.translate(camera.x, camera.y);
  context.scale(camera.scale, camera.scale);
  context.strokeStyle = accent;
  context.lineWidth = 3 / camera.scale;
  context.setLineDash([7 / camera.scale, 4 / camera.scale]);
  for (const path of edgePaths(graph, nodes)) {
    if (!edgeIds.has(path.id)) continue;
    context.beginPath();
    path.points.forEach((point, index) => {
      index
        ? context.lineTo(point.x, point.y)
        : context.moveTo(point.x, point.y);
    });
    context.stroke();
  }
  context.setLineDash([]);
  for (const node of nodes) {
    if (!nodeIds.has(node.id)) continue;
    context.beginPath();
    context.arc(node.x, node.y, node.radius + 6 / camera.scale, 0, Math.PI * 2);
    context.stroke();
  }
  context.restore();
}
