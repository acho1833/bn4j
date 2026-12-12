import type { PositionedNode, Viewport } from "../geometry";
import type { EntitySelection } from "../inspector/selection";
import type { Graph } from "../model";
import type { RelationshipPath } from "./relationship-detail";

export function paintScene(
  context: CanvasRenderingContext2D,
  graph: Graph,
  nodes: readonly PositionedNode[],
  camera: Viewport,
  selection: EntitySelection | null,
  colors: {
    ink: string;
    accent: string;
    surface: string;
    muted: string;
    edges: readonly string[];
    font: string;
  },
  paths: readonly RelationshipPath[],
) {
  context.save();
  context.translate(camera.x, camera.y);
  context.scale(camera.scale, camera.scale);
  const labelSize = Math.max(12, 12 / camera.scale);
  context.font = `${labelSize}px ${colors.font}`;
  context.textAlign = "center";
  const entities = new Map(graph.nodes.map((node) => [node.id, node]));
  for (const [index, path] of paths.entries()) {
    const active =
      selection?.kind === "relationship" &&
      path.records.some((record) => selection.id === record.id);
    context.strokeStyle = active
      ? colors.accent
      : (colors.edges[index % colors.edges.length] ?? colors.muted);
    context.fillStyle = context.strokeStyle;
    context.lineWidth = active ? 4 : 2;
    context.beginPath();
    path.points.forEach((point, index) => {
      index
        ? context.lineTo(point.x, point.y)
        : context.moveTo(point.x, point.y);
    });
    // Keep official chart colors, with a foreground boundary for light-theme
    // colors that cannot reach 3:1 against the canvas on their own.
    const stroke = context.strokeStyle;
    context.strokeStyle = colors.ink;
    context.lineWidth = active ? 6 : 4;
    context.stroke();
    context.strokeStyle = stroke;
    context.lineWidth = active ? 4 : 2;
    context.stroke();
    const end = path.points.at(-1),
      previous = path.points.at(-3);
    if (end && previous && !path.counted) {
      const angle = Math.atan2(end.y - previous.y, end.x - previous.x);
      context.beginPath();
      context.moveTo(end.x, end.y);
      context.lineTo(
        end.x - 13 * Math.cos(angle - 0.5),
        end.y - 13 * Math.sin(angle - 0.5),
      );
      context.lineTo(
        end.x - 13 * Math.cos(angle + 0.5),
        end.y - 13 * Math.sin(angle + 0.5),
      );
      context.closePath();
      context.fill();
      context.strokeStyle = colors.ink;
      context.lineWidth = 1;
      context.stroke();
    }
    const labels = path.canvasCaption.split("\n");
    const width = Math.max(
      ...labels.map((label) => context.measureText(label).width),
    );
    context.fillStyle = colors.surface;
    context.fillRect(
      path.label.x - width / 2 - 5,
      path.label.y - labelSize * 0.75,
      width + 10,
      labelSize * 1.5 * labels.length,
    );
    context.fillStyle = colors.ink;
    labels.forEach((label, index) => {
      context.fillText(
        label,
        path.label.x,
        path.label.y + 4 + index * labelSize * 1.5,
      );
    });
  }
  for (const node of nodes) {
    const entity = entities.get(node.id);
    const active = selection?.kind === "node" && selection.id === node.id;
    context.beginPath();
    context.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
    context.fillStyle = colors.surface;
    context.fill();
    context.strokeStyle = active ? colors.accent : colors.ink;
    context.lineWidth = active ? 4 : 2;
    context.stroke();
    context.fillStyle = colors.ink;
    context.font = `bold ${Math.max(14, 12 / camera.scale)}px ${colors.font}`;
    context.fillText(
      typeof entity?.properties.name === "string"
        ? entity.properties.name
        : node.id,
      node.x,
      node.y + 5,
    );
    context.font = `${labelSize}px ${colors.font}`;
    if (node.pinned)
      context.fillText("Pinned", node.x, node.y + node.radius + 18);
  }
  context.restore();
}
