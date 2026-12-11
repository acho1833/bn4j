import { cpus, freemem, totalmem } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";

function sample() {
  let idle = 0,
    total = 0;
  for (const { times } of cpus()) {
    idle += times.idle;
    total += Object.values(times).reduce((a, b) => a + b, 0);
  }
  return { idle, total };
}
export function pressure(cpu: number, memory: number, held: boolean) {
  const peak = Math.max(cpu, memory);
  return !Number.isFinite(peak) || peak >= (held ? 85 : 90);
}
export async function resources(held = false) {
  const a = sample();
  await sleep(1000);
  const b = sample();
  const cpu = 100 * (1 - (b.idle - a.idle) / (b.total - a.total));
  const memory = 100 * (1 - freemem() / totalmem());
  return {
    cpu: Math.round(cpu * 10) / 10,
    memory: Math.round(memory * 10) / 10,
    held: pressure(cpu, memory, held),
    at: Date.now(),
  };
}
