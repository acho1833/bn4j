type Window = { usedPercent: number; resetsAt: number };
type Limits = {
  status: string;
  planType: string;
  updatedAt: number;
  weekly: Window;
  session?: Window;
  monthly?: Window;
};
export function budget(limits: Limits, now = Date.now()) {
  const windows = [limits.session, limits.weekly, limits.monthly].filter(
    (w): w is Window => w != null,
  );
  if (
    limits.status !== "ok" ||
    !limits.planType ||
    !limits.weekly ||
    !Number.isFinite(limits.updatedAt) ||
    now - limits.updatedAt > 15 * 60000 ||
    windows.some(
      (w) =>
        !Number.isFinite(w.usedPercent) ||
        w.usedPercent < 0 ||
        w.usedPercent > 100,
    )
  )
    throw Error("Missing or stale subscription evidence");
  const low = windows.filter((w) => w.usedPercent >= 98);
  const remaining = 100 - Math.max(...windows.map((w) => w.usedPercent));
  const reset = low.length ? Math.max(...low.map((w) => w.resetsAt * 1000)) : 0;
  if (!Number.isFinite(reset) || reset < 0 || (low.length && reset === 0))
    throw Error("Unknown reset");
  return { remaining, reset, observed: limits.updatedAt };
}
