import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createLiveQuery, type ReadClient, type ReadPage } from ".";
import { measuredDuration, ReadDiagnostics } from "./read-diagnostics";

const page = (id: string): ReadPage => ({
  graph: { nodes: [{ id, labels: [], properties: {} }], relationships: [] },
  recordCount: 3,
  hasMore: false,
  execution: { template: "private query", parameters: {} },
  paging: { limit: 3, hasMore: false, nextCursor: null },
});
function setup() {
  let time = 10;
  const initial = vi.fn<ReadClient["initial"]["query"]>();
  const query = createLiveQuery(
    {
      initial: { query: initial },
      neighborhood: { query: vi.fn() },
    },
    { now: () => time, observedAt: () => 1_000 + time },
  );
  return {
    query,
    initial,
    time: (next: number) => {
      time = next;
    },
  };
}
describe("bounded read diagnostics", () => {
  it("measures request time, distinguishes page rows, and preserves unknown summary", async () => {
    const s = setup();
    s.initial.mockImplementationOnce(async () => {
      s.time(35);
      return page("a");
    });
    await s.query.initial({ limit: 3 });
    expect(s.query.getState().result).toMatchObject({
      recordCount: 3,
      observedAt: 1035,
      requestMs: 25,
      summary: null,
    });
    const html = renderToStaticMarkup(
      <ReadDiagnostics
        state={s.query.getState()}
        displayed={{ source: "live", nodes: 1, relationships: 0 }}
      />,
    );
    expect(html).toContain("3</dd>");
    expect(html).toContain("1 nodes");
    expect(html).toContain("Unknown");
    expect(html).not.toContain("private query");
    expect(html).not.toContain(" open=");
    expect(measuredDuration(undefined)).toBe("Unknown");
    expect(measuredDuration(null)).toBe("Unknown");
    expect(measuredDuration(0)).toBe("0.0 ms");
    expect(measuredDuration(Number.NaN)).toBe("Unknown");
  });
  it("retains accepted observations during cancellation and failure, ignores late completion and isolates tabs", async () => {
    const s = setup();
    s.initial.mockResolvedValueOnce({
      ...page("accepted"),
      summary: { availableAfterMs: 0, consumedAfterMs: 7 },
    });
    await s.query.initial({ limit: 3 });
    const accepted = s.query.getState().result;
    let resolve!: (value: ReadPage) => void;
    s.initial.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    s.time(50);
    const pending = s.query.initial({ limit: 2 });
    await Promise.resolve();
    expect(s.query.getState()).toMatchObject({
      status: "loading",
      result: accepted,
      attempt: { requestMs: null },
    });
    s.time(70);
    s.query.cancel();
    await pending;
    expect(s.query.getState()).toMatchObject({
      status: "cancelled",
      result: accepted,
      attempt: { finishedAt: 1070, requestMs: null },
    });
    const other = setup();
    other.initial.mockResolvedValueOnce(page("other-tab"));
    await other.query.initial({ limit: 3 });
    s.initial.mockImplementationOnce(async () => {
      s.time(90);
      throw new Error("secret");
    });
    await s.query.initial({ limit: 1 });
    const failed = s.query.getState();
    resolve(page("late"));
    await Promise.resolve();
    expect(s.query.getState()).toBe(failed);
    expect(failed).toMatchObject({
      status: "error",
      result: accepted,
      attempt: { requestMs: 20 },
    });
    expect(failed.graph.nodes[0].id).toBe("accepted");
    expect(other.query.getState().graph.nodes[0].id).toBe("other-tab");
    expect(JSON.stringify(failed.attempt)).not.toContain("secret");
  });
  it("accepts only the newest attempt's timing when a transport ignores abort", async () => {
    const s = setup();
    let resolve!: (value: ReadPage) => void;
    s.initial.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const old = s.query.initial({ limit: 1 });
    await Promise.resolve();
    s.time(20);
    s.initial.mockImplementationOnce(async () => {
      s.time(45);
      return page("new");
    });
    await s.query.initial({ limit: 2 });
    const accepted = s.query.getState();
    s.time(100);
    resolve(page("old"));
    await old;
    expect(s.query.getState()).toBe(accepted);
    expect(accepted.result).toMatchObject({ requestMs: 25, observedAt: 1045 });
  });
});
