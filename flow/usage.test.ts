import { expect, it } from "vitest";
import { budget } from "./usage.ts";

it("pauses at two percent and waits for every constrained window", () => {
  const now = Date.now(),
    t = Math.ceil(now / 1000);
  const weekly = { usedPercent: 97, resetsAt: t + 900 };
  const limits = { status: "ok", planType: "pro", weekly, updatedAt: now };
  expect(budget(limits).reset).toBe(0);
  const session = { usedPercent: 98, resetsAt: t + 120 };
  expect(budget({ ...limits, session }).reset).toBe((t + 120) * 1000);
  expect(
    budget({ ...limits, session, weekly: { ...weekly, usedPercent: 100 } })
      .reset,
  ).toBe((t + 900) * 1000);
  expect(() => budget({ ...limits, updatedAt: 0 })).toThrow();
  expect(() =>
    budget({ ...limits, session: { ...session, resetsAt: NaN } }),
  ).toThrow();
});

import { open } from "./state.ts";
import { applyReading } from "./watch.ts";

it("only a fresh post-reset sample can wake the same manager", () => {
  const s = open(":memory:");
  try {
    s.change("start", "pm");
    s.db.exec("UPDATE watch SET token='one'");
    const sample = { reset: 200, remaining: 2, observed: 100 };
    expect(applyReading(s, sample, "one", 100)).toBe("hold");
    expect(s.control().mode).toBe("quota");
    const restored = { reset: 0, remaining: 100, observed: 199 };
    expect(applyReading(s, restored, "one", 201)).toBe("wait");
    restored.observed = 201;
    expect(applyReading(s, restored, "one", 201)).toBe("wake");
    expect(applyReading(s, restored, "one", 202)).toBe("wait");
    applyReading(s, sample, "one", 203);
    s.change("pause");
    expect(applyReading(s, restored, "one", 204)).toBe("exit");
    s.change("stop");
    expect(applyReading(s, restored, "one", 205)).toBe("exit");
    expect(s.control().mode).toBe("stopped");
  } finally {
    s.db.close();
  }
});

import { pressure } from "./resources.ts";

it("holds on CPU or RAM saturation without flapping near 90%", () => {
  expect(pressure(90, 42, false)).toBe(true);
  expect(pressure(24, 90, false)).toBe(true);
  expect(pressure(88, 55, true)).toBe(true);
  expect(pressure(84, 84, true)).toBe(false);
  expect(pressure(NaN, 50, false)).toBe(true);
});
