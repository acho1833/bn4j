"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useEvidenceGraph } from "../evidence/context";
import {
  fitViewport,
  type Point,
  screenToWorld,
  type Viewport,
  zoomAt,
} from "../geometry";
import {
  comparisonHighlights,
  useWorkspaceComparison,
} from "../inspector/comparison-workspace";
import { useExplorationScene } from "../inspector/exploration-context";
import type { EntitySelection } from "../inspector/selection";
import type { Graph, GraphRelationship } from "../model";
import { paintScene } from "./canvas";
import {
  type ResultScope,
  relationshipDetail,
  scopeCaption,
} from "./relationship-detail";
import {
  type RelationshipGroup,
  RelationshipGroups,
} from "./relationship-groups";
import {
  edgePaths,
  hitEdge,
  initialPositions,
  moveNode,
  overlaps,
  reconcilePositions,
} from "./scene";
import {
  restoreScene,
  type SceneStateBinding,
  sceneScopeKey,
  snapshotPositions,
} from "./scene-state";

const limits = { minScale: 0.2, maxScale: 4 };
type WorkspaceSceneProps = {
  graph: Graph;
  selection: EntitySelection | null;
  onSelectionChange: (value: EntitySelection | null) => void;
  theme: string;
  /** Loaded projection metadata; no inference about database totals. */
  resultScope?: ResultScope;
  idPrefix?: string;
};

/** Opt in to independent scene sessions; the legacy WorkspaceScene stays local. */
export function InvestigationScene(
  props: WorkspaceSceneProps & { sceneState: SceneStateBinding },
) {
  return <ScopedScene key={sceneScopeKey(props.sceneState.scope)} {...props} />;
}

function ScopedScene(
  props: WorkspaceSceneProps & { sceneState: SceneStateBinding },
) {
  const [initialScene] = useState(() =>
    restoreScene(
      props.graph,
      props.sceneState.scope,
      props.sceneState.initialState,
    ),
  );
  return <SceneContents {...props} initialScene={initialScene} />;
}

export const WorkspaceScene: (
  props: WorkspaceSceneProps,
) => ReturnType<typeof SceneContents> = SceneContents;

function SceneContents({
  graph: loadedGraph,
  selection,
  onSelectionChange,
  theme,
  idPrefix = "",
  resultScope,
  sceneState,
  initialScene,
}: WorkspaceSceneProps & {
  sceneState?: SceneStateBinding;
  initialScene?: ReturnType<typeof restoreScene>;
}) {
  const evidenceGraph = useEvidenceGraph();
  const graph = evidenceGraph ?? loadedGraph;
  const [positions, setNodes] = useState(
    () => initialScene?.positions ?? initialPositions(loadedGraph),
  );
  const comparison = useWorkspaceComparison();
  const nodes = useMemo(() => {
    const visibleIds = new Set(graph.nodes.map((node) => node.id));
    return positions.filter((node) => visibleIds.has(node.id));
  }, [graph, positions]);
  const serializedNodes = useMemo(() => JSON.stringify(nodes), [nodes]);
  const [camera, setCamera] = useState<Viewport>(
    initialScene?.camera ?? { x: 270, y: 260, scale: 1 },
  );
  const exploration = useExplorationScene();
  const highlight = exploration?.highlight ?? null;
  const restore = exploration?.restore ?? 0;
  const explorationCamera = useRef<Viewport | null>(null);
  const explorationGraph = useRef(loadedGraph);
  const restored = useRef(restore);
  useEffect(() => {
    if (explorationGraph.current !== loadedGraph) {
      explorationGraph.current = loadedGraph;
      explorationCamera.current = null;
    }
    if (highlight?.graph === graph && !explorationCamera.current)
      explorationCamera.current = camera;
    if (restored.current !== restore) {
      restored.current = restore;
      if (explorationCamera.current) setCamera(explorationCamera.current);
      explorationCamera.current = null;
    }
  }, [highlight, graph, loadedGraph, camera, restore]);
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const savedCamera = useRef<Viewport | null>(null);
  const registerView = comparison?.registerView;
  useEffect(
    () =>
      registerView?.({
        capture: () => {
          savedCamera.current = { ...cameraRef.current };
        },
        restore: () => {
          if (savedCamera.current) setCamera(savedCamera.current);
          savedCamera.current = null;
        },
      }),
    [registerView],
  );
  const evidence = comparison?.evidence ?? null;
  const aId = comparison?.aId ?? null;
  const bId = comparison?.bId ?? null;
  const [size, setSize] = useState({ width: 600, height: 500 });
  const [failure, setFailure] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [positionControls, setPositionControls] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const initiallyFitted = useRef(initialScene?.camera != null);
  const initialFitCamera = useRef<Viewport | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const gesture = useRef<{
    start: Point;
    last: Point;
    nodeId?: string;
    moved: boolean;
  } | null>(null);
  const grouping = useMemo(
    () => new RelationshipGroups(graph.relationships),
    [graph.relationships],
  );
  const paths = useMemo(
    () => edgePaths(graph, nodes, grouping),
    [graph, nodes, grouping],
  );
  const detailHistory = useRef<ReadonlySet<RelationshipGroup>>(new Set());
  const detail = useMemo(
    () =>
      relationshipDetail(grouping, paths, camera.scale, detailHistory.current),
    [grouping, paths, camera.scale],
  );
  const highlights = useMemo(() => comparisonHighlights(evidence), [evidence]);
  const highlightedPaths = useMemo(
    () =>
      detail.paths.map((path) => ({
        path,
        groups: [
          ...new Set(
            path.records.flatMap((record) => {
              const group = highlights.relationships.get(record.id);
              return group ? [group] : [];
            }),
          ),
        ],
      })),
    [detail, highlights],
  );
  useEffect(() => {
    detailHistory.current = detail.expanded;
  }, [detail]);
  const [bundle, setBundle] = useState<readonly GraphRelationship[] | null>(
    null,
  );
  const bundleHeading = useRef<HTMLHeadingElement>(null);
  const bundleOpener = useRef<HTMLButtonElement | null>(null);
  const persistent = sceneState !== undefined;
  const savedPositions = useMemo(
    () => (persistent ? snapshotPositions(positions) : null),
    [positions, persistent],
  );
  const sessionScope = useRef(sceneState?.scope);
  const onSceneChange = useRef(sceneState?.onChange);
  onSceneChange.current = sceneState?.onChange;
  useEffect(() => {
    const origin =
      camera === initialFitCamera.current ? "initial-fit" : undefined;
    if (origin) initialFitCamera.current = null;
    if (sessionScope.current && savedPositions)
      onSceneChange.current?.(
        { scope: sessionScope.current, camera, positions: savedPositions },
        origin,
      );
  }, [camera, savedPositions]);
  useEffect(() => {
    if (bundle) bundleHeading.current?.focus();
  }, [bundle]);
  function openRecords(records: readonly GraphRelationship[]) {
    if (records.length === 1 && records[0])
      onSelectionChange({ kind: "relationship", id: records[0].id });
    else setBundle(records);
  }
  function closeBundle() {
    setBundle(null);
    const opener = bundleOpener.current;
    (opener?.isConnected ? opener : canvas.current)?.focus();
  }
  const collisions = overlaps(nodes);
  const selectedNode =
    selection?.kind === "node"
      ? nodes.find((node) => node.id === selection.id)
      : undefined;
  useEffect(() => {
    setNodes((current) => reconcilePositions(loadedGraph, current));
  }, [loadedGraph]);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      setCamera((current) =>
        zoomAt(
          current,
          { x: event.clientX - rect.left, y: event.clientY - rect.top },
          Math.exp(-Math.max(-200, Math.min(200, event.deltaY)) * 0.002),
          limits,
        ),
      );
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, []);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) {
        setSize({
          width: entry.contentRect.width,
          height: entry.contentRect.height,
        });
        if (!initiallyFitted.current && entry.contentRect.width > 80) {
          initiallyFitted.current = true;
          const initial = initialPositions(graph);
          const bounds = [
            ...initial,
            ...edgePaths(graph, initial).flatMap((path) =>
              path.points.map((point) => ({ ...point, radius: 15 })),
            ),
          ];
          const fitted = fitViewport(bounds, {
            width: entry.contentRect.width,
            height: entry.contentRect.height,
            padding: 40,
            ...limits,
          }).viewport;
          initialFitCamera.current = fitted;
          setCamera(fitted);
        }
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [graph]);
  useEffect(() => {
    // Theme is an explicit redraw input because CSS variables are read here.
    void theme;
    void attempt;
    try {
      const element = canvas.current;
      const context = element?.getContext("2d");
      if (!element || !context) {
        setFailure(true);
        return;
      }
      const ratio = window.devicePixelRatio || 1;
      element.width = Math.round(size.width * ratio);
      element.height = Math.round(size.height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, size.width, size.height);
      const style = getComputedStyle(element);
      const color = (name: string) => style.getPropertyValue(name).trim();
      paintScene(
        context,
        graph,
        nodes,
        camera,
        selection,
        {
          ink: color("--ink"),
          accent: color("--ring"),
          surface: color("--popover"),
          muted: color("--muted-foreground"),
          edges: [color("--chart-1"), color("--chart-2")],
          font: style.fontFamily,
        },
        detail.paths,
      );
      if (highlight?.graph === graph) {
        const recordIds = new Set(highlight.relationshipIds);
        const nodeIds = new Set(highlight.nodeIds);
        context.save();
        context.translate(camera.x, camera.y);
        context.scale(camera.scale, camera.scale);
        context.strokeStyle = color("--ring");
        context.lineWidth = 3 / camera.scale;
        context.setLineDash([7 / camera.scale, 4 / camera.scale]);
        for (const path of detail.paths) {
          if (!path.records.some((record) => recordIds.has(record.id)))
            continue;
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
          context.arc(
            node.x,
            node.y,
            node.radius + 6 / camera.scale,
            0,
            Math.PI * 2,
          );
          context.stroke();
        }
        context.restore();
      }
      if (aId !== null || bId !== null) {
        context.save();
        context.translate(camera.x, camera.y);
        context.scale(camera.scale, camera.scale);
        const colors = {
          Shared: color("--chart-1"),
          "A only": color("--chart-2"),
          "B only": color("--chart-3"),
        };
        context.lineWidth = 3 / camera.scale;
        context.setLineDash([6 / camera.scale, 4 / camera.scale]);
        for (const { path, groups } of highlightedPaths) {
          for (const [index, group] of groups.entries()) {
            context.setLineDash([
              6 / camera.scale,
              (groups.length * 10 - 6) / camera.scale,
            ]);
            context.lineDashOffset = (-index * 10) / camera.scale;
            context.strokeStyle = colors[group];
            context.beginPath();
            path.points.forEach((point, index) => {
              index
                ? context.lineTo(point.x, point.y)
                : context.moveTo(point.x, point.y);
            });
            context.stroke();
          }
        }
        context.setLineDash([6 / camera.scale, 4 / camera.scale]);
        context.lineDashOffset = 0;
        for (const node of nodes) {
          const group = highlights.nodes.get(node.id);
          const slots = [
            node.id === aId ? "A" : "",
            node.id === bId ? "B" : "",
          ].filter(Boolean);
          if (!group && !slots.length) continue;
          context.strokeStyle = group ? colors[group] : color("--ring");
          context.beginPath();
          context.arc(
            node.x,
            node.y,
            node.radius + 6 / camera.scale,
            0,
            Math.PI * 2,
          );
          context.stroke();
          context.fillStyle = color("--ink");
          context.font = `${12 / camera.scale}px ${style.fontFamily}`;
          context.fillText(
            [...slots, ...(group ? [group] : [])].join(" · "),
            node.x,
            node.y - node.radius - 12 / camera.scale,
          );
        }
        context.restore();
      }
      setFailure(false);
    } catch {
      setFailure(true);
    }
  }, [
    graph,
    nodes,
    camera,
    selection,
    size,
    theme,
    attempt,
    highlights,
    highlightedPaths,
    highlight,
    detail,
    aId,
    bId,
  ]);

  function fitGraph() {
    const all = [
      ...nodes,
      ...paths.flatMap((path) =>
        path.points.map((point) => ({ ...point, radius: 15 })),
      ),
    ];
    setCamera(fitViewport(all, { ...size, ...limits, padding: 40 }).viewport);
  }
  function zoom(
    factor: number,
    cursor = { x: size.width / 2, y: size.height / 2 },
  ) {
    setCamera((current) => zoomAt(current, cursor, factor, limits));
  }
  function pin() {
    if (selectedNode)
      setNodes((current) =>
        current.map((node) =>
          node.id === selectedNode.id
            ? { ...node, pinned: !node.pinned }
            : node,
        ),
      );
  }
  function nudge(dx: number, dy: number) {
    if (selectedNode)
      setNodes((current) =>
        moveNode(current, selectedNode.id, {
          x: selectedNode.x + dx,
          y: selectedNode.y + dy,
        }),
      );
  }
  function local(event: { clientX: number; clientY: number }) {
    const rect = canvas.current?.getBoundingClientRect();
    return {
      x: event.clientX - (rect?.left ?? 0),
      y: event.clientY - (rect?.top ?? 0),
    };
  }
  return (
    <div className="scene">
      <fieldset className="scene-toolbar" aria-label="Graph controls">
        <Button variant="outline" onClick={fitGraph}>
          Fit graph
        </Button>
        <Button
          variant="outline"
          aria-label="Zoom in"
          onClick={() => zoom(1.25)}
        >
          +
        </Button>
        <Button
          variant="outline"
          aria-label="Zoom out"
          onClick={() => zoom(0.8)}
        >
          −
        </Button>
        <span className="muted" aria-live="polite">
          {Math.round(camera.scale * 100)}%
        </span>
        <Button
          variant="outline"
          aria-expanded={positionControls}
          aria-controls={`${idPrefix}pan-controls ${idPrefix}node-move-controls`}
          onClick={() => setPositionControls((value) => !value)}
        >
          Position controls
        </Button>
        <span id={`${idPrefix}pan-controls`} hidden={!positionControls}>
          <Button
            variant="outline"
            onClick={() => setCamera((c) => ({ ...c, x: c.x + 60 }))}
          >
            Pan right
          </Button>
          <Button
            variant="outline"
            onClick={() => setCamera((c) => ({ ...c, x: c.x - 60 }))}
          >
            Pan left
          </Button>
          <Button
            variant="outline"
            onClick={() => setCamera((c) => ({ ...c, y: c.y + 60 }))}
          >
            Pan down
          </Button>
          <Button
            variant="outline"
            onClick={() => setCamera((c) => ({ ...c, y: c.y - 60 }))}
          >
            Pan up
          </Button>
        </span>
      </fieldset>
      <div ref={host} className="scene-viewport">
        <canvas
          ref={canvas}
          tabIndex={0}
          aria-label="Interactive graph"
          aria-describedby={`${idPrefix}scene-help`}
          data-camera={JSON.stringify(camera)}
          data-positions={serializedNodes}
          onKeyDown={(event) => {
            const delta: Record<string, Point> = {
              ArrowLeft: { x: -20, y: 0 },
              ArrowRight: { x: 20, y: 0 },
              ArrowUp: { x: 0, y: -20 },
              ArrowDown: { x: 0, y: 20 },
            };
            const direction = delta[event.key];
            if (direction) {
              event.preventDefault();
              if (event.shiftKey) nudge(direction.x, direction.y);
              else
                setCamera((c) => ({
                  ...c,
                  x: c.x + direction.x,
                  y: c.y + direction.y,
                }));
            }
            if (event.key === "+" || event.key === "=") {
              event.preventDefault();
              zoom(1.25);
            }
            if (event.key === "-") {
              event.preventDefault();
              zoom(0.8);
            }
            if (event.key.toLowerCase() === "f") {
              event.preventDefault();
              fitGraph();
            }
            if (event.key.toLowerCase() === "p") {
              event.preventDefault();
              pin();
            }
            if (event.key === "Escape") onSelectionChange(null);
          }}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            const point = local(event),
              world = screenToWorld(point, camera);
            const node = nodes.find(
              (node) =>
                Math.hypot(node.x - world.x, node.y - world.y) <= node.radius,
            );
            gesture.current = {
              start: point,
              last: point,
              nodeId: node?.id,
              moved: false,
            };
            event.currentTarget.setPointerCapture(event.pointerId);
            event.currentTarget.focus();
            if (node) onSelectionChange({ kind: "node", id: node.id });
          }}
          onPointerMove={(event) => {
            const drag = gesture.current;
            if (!drag) return;
            const point = local(event);
            if (Math.hypot(point.x - drag.start.x, point.y - drag.start.y) > 3)
              drag.moved = true;
            if (drag.moved) {
              if (drag.nodeId)
                setNodes((current) =>
                  moveNode(
                    current,
                    drag.nodeId ?? "",
                    screenToWorld(point, camera),
                  ),
                );
              else
                setCamera((c) => ({
                  ...c,
                  x: c.x + point.x - drag.last.x,
                  y: c.y + point.y - drag.last.y,
                }));
            }
            drag.last = point;
          }}
          onPointerUp={(event) => {
            const drag = gesture.current;
            if (drag && !drag.moved && !drag.nodeId) {
              const edgeId = hitEdge(
                detail.paths,
                screenToWorld(local(event), camera),
                12 / camera.scale,
              );
              const path = detail.paths.find((path) => path.id === edgeId);
              if (path) {
                bundleOpener.current = null;
                openRecords(path.records);
              } else onSelectionChange(null);
            }
            gesture.current = null;
          }}
          onPointerCancel={() => {
            gesture.current = null;
          }}
        />
        {failure && (
          <div className="scene-message" role="alert">
            <h3>Graph could not be drawn</h3>
            <p>Use the entity list to inspect every loaded record.</p>
            <Button onClick={() => setAttempt((value) => value + 1)}>
              Retry drawing
            </Button>
          </div>
        )}
        {!graph.nodes.length && (
          <div className="scene-message">
            <h3>No graph loaded</h3>
            <p>Load the sample to explore nodes and directed relationships.</p>
          </div>
        )}
      </div>
      <p id={`${idPrefix}scene-help`} className="scene-help">
        Click to inspect · drag node to move · drag background to pan · wheel to
        zoom at cursor · arrows pan · F fits · select via entity list · Shift +
        arrows move selected node · P pins
      </p>
      <details className="relationship-groups">
        <summary>
          Relationship groups · {grouping.groups.length} loaded endpoint pairs
        </summary>
        <p>
          {scopeCaption(resultScope)} Opening a group makes no query. Use the
          workspace loading controls separately to load more.
        </p>
        {detail.paths.map((path) => (
          <Button
            key={path.id}
            variant="outline"
            onClick={(event) => {
              bundleOpener.current = event.currentTarget;
              openRecords(path.records);
            }}
          >
            {path.caption}
          </Button>
        ))}
      </details>
      {bundle && (
        <section
          className="relationship-records"
          aria-label="Represented relationship records"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              closeBundle();
            }
          }}
        >
          <h3 ref={bundleHeading} tabIndex={-1}>
            {bundle.length} represented loaded records
          </h3>
          <p>
            Exact IDs captured when opened; counts exclude records outside this
            loaded view.
          </p>
          {bundle.map((record) => (
            <Button
              key={record.id}
              variant="outline"
              aria-pressed={
                selection?.kind === "relationship" && selection.id === record.id
              }
              onClick={() =>
                onSelectionChange({ kind: "relationship", id: record.id })
              }
            >
              {JSON.stringify(record.id)} · {record.type} ·{" "}
              {JSON.stringify(record.source)} → {JSON.stringify(record.target)}
              {record.source === record.target ? " · self-loop" : ""}
              {!grouping.relationship(record.id)
                ? " · outside current view"
                : ""}
            </Button>
          ))}
          <Button variant="outline" onClick={closeBundle}>
            Close represented records
          </Button>
        </section>
      )}
      <fieldset className="scene-toolbar" aria-label="Selected node controls">
        {comparison && (
          <>
            <Button
              variant="outline"
              disabled={!selectedNode}
              onClick={() => {
                if (selectedNode) comparison.pick("a", selectedNode.id);
              }}
            >
              Use selected graph node as A
            </Button>
            <Button
              variant="outline"
              disabled={!selectedNode}
              onClick={() => {
                if (selectedNode) comparison.pick("b", selectedNode.id);
              }}
            >
              Use selected graph node as B
            </Button>
            <span>
              Comparison: dashed Shared, A only and B only evidence follows
              direction and type filters. Exact IDs are available in the
              comparison tables and results.
            </span>
          </>
        )}
        <span>
          {selectedNode
            ? `${String(graph.nodes.find((node) => node.id === selectedNode.id)?.properties.name ?? selectedNode.id)} · ${selectedNode.pinned ? "Pinned" : "Free"}`
            : "Select a node to move or pin"}
        </span>
        <Button variant="outline" disabled={!selectedNode} onClick={pin}>
          {selectedNode?.pinned ? "Unpin node" : "Pin node"}
        </Button>
        <span id={`${idPrefix}node-move-controls`} hidden={!positionControls}>
          <Button
            variant="outline"
            disabled={!selectedNode || selectedNode.pinned}
            onClick={() => nudge(-20, 0)}
          >
            Move left
          </Button>
          <Button
            variant="outline"
            disabled={!selectedNode || selectedNode.pinned}
            onClick={() => nudge(20, 0)}
          >
            Move right
          </Button>
          <Button
            variant="outline"
            disabled={!selectedNode || selectedNode.pinned}
            onClick={() => nudge(0, -20)}
          >
            Move up
          </Button>
          <Button
            variant="outline"
            disabled={!selectedNode || selectedNode.pinned}
            onClick={() => nudge(0, 20)}
          >
            Move down
          </Button>
        </span>
      </fieldset>
      <div className="scene-status" role="status">
        {collisions.length
          ? `${collisions.length} unresolved node overlap(s): ${collisions.map((pair) => pair.map((id) => JSON.stringify(id)).join(" / ")).join(", ")}. Unpin and move nodes to resolve.`
          : "No node overlaps."}{" "}
        <Button
          variant="link"
          onClick={() =>
            setNodes((current) =>
              initialPositions(loadedGraph).map(
                (node) =>
                  current.find((old) => old.id === node.id && old.pinned) ??
                  node,
              ),
            )
          }
        >
          Recover free placements
        </Button>
      </div>
    </div>
  );
}
