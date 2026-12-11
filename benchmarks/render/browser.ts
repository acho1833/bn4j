import { worldToScreen } from "../../src/graph/geometry/index.ts";
import type { GraphPayload } from "../fixtures/generate.ts";
import {
  camera,
  HEIGHT,
  pick,
  scene,
  stats,
  triangles,
  WIDTH,
} from "./scene.ts";

function renderer(canvas: HTMLCanvasElement, kind: "canvas" | "webgl2") {
  if (kind === "canvas") {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas2D unavailable");
    return {
      info: "Canvas2D (acceleration not exposed by context)",
      draw(edges: number[], nodes: number[], selected: boolean) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, WIDTH, HEIGHT);
        for (const [vertices, color] of [
          [edges, "#808080"],
          [nodes, selected ? "#ff8000" : "#0080ff"],
        ] as const) {
          ctx.fillStyle = color;
          ctx.beginPath();
          for (let i = 0; i < vertices.length; i += 6) {
            ctx.moveTo(vertices[i], vertices[i + 1]);
            ctx.lineTo(vertices[i + 2], vertices[i + 3]);
            ctx.lineTo(vertices[i + 4], vertices[i + 5]);
            ctx.closePath();
          }
          ctx.fill();
        }
      },
      pixels: () => Array.from(ctx.getImageData(0, 0, WIDTH, HEIGHT).data),
    };
  }
  const gl = canvas.getContext("webgl2", {
    antialias: true,
    preserveDrawingBuffer: true,
  });
  if (!gl) throw new Error("WebGL2 unavailable");
  const shader = (kind: number, source: string) => {
    const s = gl.createShader(kind);
    if (!s) throw new Error("Shader allocation failed");
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
      throw new Error(gl.getShaderInfoLog(s) ?? "Shader failed");
    return s;
  };
  const program = gl.createProgram();
  if (!program) throw new Error("Program allocation failed");
  gl.attachShader(
    program,
    shader(
      gl.VERTEX_SHADER,
      "#version 300 es\nin vec2 position;void main(){gl_Position=vec4(position/vec2(400.,-300.)+vec2(-1.,1.),0.,1.);}",
    ),
  );
  gl.attachShader(
    program,
    shader(
      gl.FRAGMENT_SHADER,
      "#version 300 es\nprecision highp float;uniform vec3 color;out vec4 pixel;void main(){pixel=vec4(color,1.);}",
    ),
  );
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(program) ?? "Link failed");
  // biome-ignore lint/correctness/useHookAtTopLevel: WebGL API, not a React hook.
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  const position = gl.getAttribLocation(program, "position"),
    color = gl.getUniformLocation(program, "color");
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  const debug = gl.getExtension("WEBGL_debug_renderer_info");
  return {
    info: debug
      ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL))
      : "Unavailable (masked)",
    draw(edges: number[], nodes: number[], selected: boolean) {
      if (gl.isContextLost()) throw new Error("WebGL context lost");
      gl.clearColor(1, 1, 1, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      for (const [vertices, rgb] of [
        [edges, [128 / 255, 128 / 255, 128 / 255]],
        [nodes, selected ? [1, 128 / 255, 0] : [0, 128 / 255, 1]],
      ] as const) {
        gl.bufferData(
          gl.ARRAY_BUFFER,
          new Float32Array(vertices),
          gl.DYNAMIC_DRAW,
        );
        gl.uniform3f(color, rgb[0], rgb[1], rgb[2]);
        gl.drawArrays(gl.TRIANGLES, 0, vertices.length / 2);
      }
      gl.flush();
    },
    pixels: () => {
      const bytes = new Uint8Array(WIDTH * HEIGHT * 4);
      gl.readPixels(0, 0, WIDTH, HEIGHT, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      const flipped = new Uint8Array(bytes.length);
      for (let y = 0; y < HEIGHT; y++)
        flipped.set(
          bytes.subarray(y * WIDTH * 4, (y + 1) * WIDTH * 4),
          (HEIGHT - y - 1) * WIDTH * 4,
        );
      return Array.from(flipped);
    },
  };
}
const raf = () =>
  new Promise<number>((resolve) => requestAnimationFrame(resolve));
export async function run(graph: GraphPayload, kind: "canvas" | "webgl2") {
  const start = performance.now();
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  document.body.replaceChildren(canvas);
  const s = scene(graph),
    backend = renderer(canvas, kind);
  const draw = (frame: number, selected = false) => {
    const mesh = triangles(s, camera(s.initial, frame));
    backend.draw(mesh.edges, mesh.nodes, selected);
  };
  draw(0);
  await raf();
  await raf();
  const firstUsefulMs = performance.now() - start;
  for (let i = 0; i < 30; i++) {
    await raf();
    draw(i);
  }
  const frameMs: number[] = [],
    submissionMs: number[] = [];
  let previous = await raf();
  for (let i = 0; i < 120; i++) {
    const begin = performance.now();
    draw(i);
    submissionMs.push(performance.now() - begin);
    const now = await raf();
    frameMs.push(now - previous);
    previous = now;
  }
  const selectionMs: number[] = [];
  for (let i = 0; i < 20; i++) {
    await raf();
    const begin = performance.now();
    const view = camera(s.initial, 0);
    const point = worldToScreen(s.nodes[0], view);
    if (pick(s, view, point) !== s.nodes[0].id)
      throw new Error("Selection diverged");
    draw(0, i % 2 === 0);
    await raf();
    selectionMs.push(performance.now() - begin);
  }
  draw(0);
  await raf();
  await raf();
  return {
    kind,
    renderer: backend.info,
    firstUsefulMs,
    frameMs,
    frame: stats(frameMs),
    submissionMs,
    submission: stats(submissionMs),
    selectionMs,
    selection: stats(selectionMs),
    totalNodes: s.nodes.length,
    totalEdges: s.edges.length,
    drawnNodes: s.nodes.length,
    drawnEdges: s.edges.length,
    pixels: backend.pixels(),
  };
}
