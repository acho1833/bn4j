import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

function luminance(hex: string) {
  const channels = hex.replace("#", "");
  const expanded =
    channels.length === 3
      ? [...channels].map((channel) => channel.repeat(2)).join("")
      : channels;
  const linear = [0, 2, 4].map((offset) => {
    const channel =
      Number.parseInt(expanded.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

it("enabled Connect contrast", () => {
  const css = readFileSync(
    new URL("./connection-panel.module.css", import.meta.url),
    "utf8",
  );
  const rule = css.match(
    /\.panel button\[data-variant="default"\]\s*\{([^}]+)\}/,
  )?.[1];
  expect(rule).toBeDefined();
  function resolve(property: string, tokens: Record<string, string>) {
    const value = rule?.match(
      new RegExp(`(?:^|;)\\s*${property}:\\s*([^;]+)`),
    )?.[1];
    expect(value).toBeDefined();
    const variable = value?.match(/^var\((--[\w-]+),\s*(#[\da-f]+)\)$/i);
    const color = variable ? (tokens[variable[1]] ?? variable[2]) : value;
    expect(color).toMatch(/^#(?:[\da-f]{3}|[\da-f]{6})$/i);
    return luminance(color as string);
  }
  // Both supplied enabled-button pixel samples use this primary palette.
  // Empty tokens exercise the actual standalone CSS fallbacks independently.
  const palettes: Record<string, string>[] = [
    { "--primary": "#d78c6d", "--primary-foreground": "#ffffff" },
    {},
  ];
  const ratios = palettes.map((tokens) => {
    const foreground = resolve("color", tokens);
    const background = resolve("background", tokens);
    return (
      (Math.max(foreground, background) + 0.05) /
      (Math.min(foreground, background) + 0.05)
    );
  });
  expect(
    Math.min(...ratios),
    `measured primary and fallback ratios: ${ratios.join(", ")}`,
  ).toBeGreaterThanOrEqual(4.5);
});
