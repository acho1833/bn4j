import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("disables workspace button transitions under reduced motion", () => {
  const css = readFileSync(
    new URL("./connection-panel.module.css", import.meta.url),
    "utf8",
  );
  const reduced = css.split("@media (prefers-reduced-motion: reduce) {")[1];
  expect(reduced).toBeDefined();
  // The workspace uses two classes. The panel wildcard alone loses the cascade.
  const override = reduced.match(
    /\.panel button\[data-variant\][^{]*\{([^}]+)\}/,
  );
  expect(override, "Missing reduced motion button override").not.toBeNull();
  expect(override?.[1]).toMatch(/transition:\s*none;/);
});
