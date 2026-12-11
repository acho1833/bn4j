/** Coordinates are centers; IDs are opaque and compared as exact strings. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** screen = world * scale + translation (in screen pixels). */
export interface Viewport extends Point {
  readonly scale: number;
}

export interface ScaleLimits {
  readonly minScale: number;
  readonly maxScale: number;
}

export interface Circle extends Point {
  readonly radius: number;
}

export interface PositionedNode extends Circle {
  readonly id: string;
  readonly pinned?: boolean;
}

export class GeometryInputError extends RangeError {
  readonly code = "invalid-geometry-input";
}

function requireInput(condition: boolean, message: string): void {
  if (!condition) throw new GeometryInputError(message);
}

function finite(...values: number[]): boolean {
  return values.every(Number.isFinite);
}

function checkPoint(point: Point): void {
  requireInput(finite(point.x, point.y), "Coordinates must be finite");
}

function checkCircle(circle: Circle): void {
  checkPoint(circle);
  requireInput(
    finite(circle.radius) && circle.radius >= 0,
    "Radius must be finite and nonnegative",
  );
}

function checkViewport(viewport: Viewport): void {
  checkPoint(viewport);
  requireInput(
    finite(viewport.scale) && viewport.scale > 0,
    "Scale must be finite and positive",
  );
}

function checkLimits(limits: ScaleLimits): void {
  requireInput(
    finite(limits.minScale, limits.maxScale) &&
      limits.minScale > 0 &&
      limits.maxScale >= limits.minScale,
    "Scale limits must be positive, finite and ordered",
  );
}

function clampScale(scale: number, limits: ScaleLimits): number {
  return Math.max(limits.minScale, Math.min(limits.maxScale, scale));
}

export function worldToScreen(point: Point, viewport: Viewport): Point {
  checkPoint(point);
  checkViewport(viewport);
  const result = {
    x: point.x * viewport.scale + viewport.x,
    y: point.y * viewport.scale + viewport.y,
  };
  checkPoint(result);
  return result;
}

export function screenToWorld(point: Point, viewport: Viewport): Point {
  checkPoint(point);
  checkViewport(viewport);
  const result = {
    x: (point.x - viewport.x) / viewport.scale,
    y: (point.y - viewport.y) / viewport.scale,
  };
  checkPoint(result);
  return result;
}

/** Cursor is in screen pixels. Clamping still preserves its world anchor. */
export function zoomAt(
  viewport: Viewport,
  cursor: Point,
  factor: number,
  limits: ScaleLimits,
): Viewport {
  checkLimits(limits);
  requireInput(
    finite(factor) && factor > 0,
    "Zoom factor must be positive and finite",
  );
  const anchor = screenToWorld(cursor, viewport);
  const scale = clampScale(viewport.scale * factor, limits);
  const result = {
    x: cursor.x - anchor.x * scale,
    y: cursor.y - anchor.y * scale,
    scale,
  };
  checkViewport(result);
  return result;
}

export interface FitOptions extends ScaleLimits {
  readonly width: number;
  readonly height: number;
  readonly padding: number;
}

export interface FitResult {
  readonly viewport: Viewport;
  /** False when minScale prevents fitting every circle within padding. */
  readonly fits: boolean;
}

/** Empty views center the origin at clamped scale 1; point views use maxScale. */
export function fitViewport(
  circles: readonly Circle[],
  options: FitOptions,
): FitResult {
  checkLimits(options);
  const { width, height, padding } = options;
  requireInput(
    finite(width, height, padding) &&
      width > 0 &&
      height > 0 &&
      padding >= 0 &&
      padding * 2 < Math.min(width, height),
    "Viewport must have positive space inside padding",
  );
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const circle of circles) {
    checkCircle(circle);
    minX = Math.min(minX, circle.x - circle.radius);
    minY = Math.min(minY, circle.y - circle.radius);
    maxX = Math.max(maxX, circle.x + circle.radius);
    maxY = Math.max(maxY, circle.y + circle.radius);
  }
  if (circles.length === 0) {
    return {
      viewport: { x: width / 2, y: height / 2, scale: clampScale(1, options) },
      fits: true,
    };
  }
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  requireInput(finite(spanX, spanY), "Circle bounds overflow");
  const ideal = Math.min(
    spanX === 0 ? Infinity : (width - 2 * padding) / spanX,
    spanY === 0 ? Infinity : (height - 2 * padding) / spanY,
  );
  const scale = clampScale(ideal, options);
  const viewport = {
    x: width / 2 - (minX / 2 + maxX / 2) * scale,
    y: height / 2 - (minY / 2 + maxY / 2) * scale,
    scale,
  };
  checkViewport(viewport);
  return { viewport, fits: scale <= ideal };
}

export interface PlacementRequest {
  readonly id: string;
  readonly radius: number;
  /** A new pin is either placed exactly here or reported unsatisfied. */
  readonly pin?: Point;
}

export interface PlacementOptions {
  readonly clearance: number;
  /** Global candidate budget, default 4096; hard maximum 100000. */
  readonly maxAttempts?: number;
  /** Global pair comparison budget, default 100000; hard maximum 1000000. */
  readonly maxComparisons?: number;
}

export interface PlacementFailure {
  readonly id: string;
  readonly reason: "pin-overlap" | "budget-exhausted" | "coordinate-overflow";
}

export interface PlacementResult {
  readonly nodes: readonly PositionedNode[];
  readonly added: readonly PositionedNode[];
  readonly unsatisfied: readonly PlacementFailure[];
  readonly attempts: number;
  readonly comparisons: number;
}

function idAngle(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) {
    hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  }
  return ((hash >>> 0) / 4294967296) * Math.PI * 2;
}

/**
 * Fixed existing nodes are obstacles, including unrelated components. Existing
 * IDs in requests are no-ops. Duplicate new IDs must agree in radius and pin.
 * Candidate search is deterministic by ID, with 32 samples per expanding ring.
 * Ring distances are at least one world unit; distinct IDs cannot share a center.
 * Existing overlaps are preserved; unsatisfied refers only to requested nodes.
 */
export function expandNeighborhood(
  existing: readonly PositionedNode[],
  requests: readonly PlacementRequest[],
  anchorId: string,
  options: PlacementOptions,
): PlacementResult {
  const { clearance, maxAttempts = 4096, maxComparisons = 100000 } = options;
  requireInput(
    finite(clearance) && clearance >= 0,
    "Clearance must be finite and nonnegative",
  );
  requireInput(
    Number.isInteger(maxAttempts) && maxAttempts >= 0 && maxAttempts <= 100000,
    "Invalid candidate budget",
  );
  requireInput(
    Number.isInteger(maxComparisons) &&
      maxComparisons >= 0 &&
      maxComparisons <= 1000000,
    "Invalid comparison budget",
  );
  const byId = new Map<string, PositionedNode>();
  for (const node of existing) {
    checkCircle(node);
    requireInput(!byId.has(node.id), "Existing IDs must be unique");
    byId.set(node.id, node);
  }
  const anchor = byId.get(anchorId);
  requireInput(anchor !== undefined, "Anchor must exist");
  // Narrow separately so callers always receive a typed input error above.
  if (!anchor) throw new GeometryInputError("Anchor must exist");
  const pending = new Map<string, PlacementRequest>();
  for (const request of requests) {
    requireInput(
      finite(request.radius) && request.radius >= 0,
      "Radius must be finite and nonnegative",
    );
    if (request.pin) checkPoint(request.pin);
    if (byId.has(request.id)) continue;
    const prior = pending.get(request.id);
    requireInput(
      !prior ||
        (prior.radius === request.radius &&
          prior.pin?.x === request.pin?.x &&
          prior.pin?.y === request.pin?.y),
      "Conflicting duplicate request",
    );
    pending.set(request.id, request);
  }
  const nodes = [...existing];
  const added: PositionedNode[] = [];
  const unsatisfied: PlacementFailure[] = [];
  let attempts = 0;
  let comparisons = 0;
  const ordered = [...pending.values()].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  for (const request of ordered) {
    let placed = false;
    let reason: PlacementFailure["reason"] = "budget-exhausted";
    const startAngle = idAngle(request.id);
    for (let sample = 0; attempts < maxAttempts; sample++) {
      attempts++;
      const angle = startAngle + ((sample % 32) * Math.PI * 2) / 32;
      const distance =
        Math.max(1, anchor.radius + request.radius + clearance) +
        Math.floor(sample / 32) * Math.max(1, 2 * request.radius + clearance);
      const point = request.pin ?? {
        x: anchor.x + Math.cos(angle) * distance,
        y: anchor.y + Math.sin(angle) * distance,
      };
      if (!finite(point.x, point.y, distance)) {
        reason = "coordinate-overflow";
        break;
      }
      let overlaps = false;
      let exhausted = false;
      for (const node of nodes) {
        if (comparisons >= maxComparisons) {
          exhausted = true;
          break;
        }
        comparisons++;
        const required = request.radius + node.radius + clearance;
        if (
          (point.x === node.x && point.y === node.y) ||
          Math.hypot(point.x - node.x, point.y - node.y) < required
        ) {
          overlaps = true;
          break;
        }
      }
      if (exhausted) break;
      if (!overlaps) {
        const node: PositionedNode = {
          ...point,
          id: request.id,
          radius: request.radius,
          ...(request.pin ? { pinned: true } : {}),
        };
        nodes.push(node);
        added.push(node);
        placed = true;
        break;
      }
      if (request.pin) {
        reason = "pin-overlap";
        break;
      }
    }
    if (!placed) unsatisfied.push({ id: request.id, reason });
  }
  return { nodes, added, unsatisfied, attempts, comparisons };
}
