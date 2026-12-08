import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import design from "../brand/tokens.json";

const themes = ["light", "dark"] as const;
type Theme = typeof themes[number];
const variables = new Map(design.color.tokens.map(({ name, value }) => [name, value]));
const css = readFileSync(new URL("../brand/tokens.css", import.meta.url), "utf8");

function color(name: string, theme: Theme): string {
  const value = variables.get(name);
  if (!value) throw new Error("Unknown color token " + name);
  const shade = typeof value === "string" ? value : value[theme];
  return shade.startsWith("{") ? color(shade.slice(1, -1), theme) : shade;
}

function luminance(hex: string) {
  const channels = hex.slice(1).match(/../g)?.map((part) => parseInt(part, 16) / 255);
  if (!channels || channels.length !== 3) throw new Error("Expected an RGB color");
  const linear = channels.map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}

it.each(themes)("keeps essential text and status indicators readable in %s", (theme) => {
  for (const background of ["background", "surface", "background-warm"]) {
    const surface = luminance(color(background, theme));
    for (const name of ["text-primary", "text-secondary", "status-ready", "status-warn", "status-danger", "status-info"]) {
      const text = luminance(color(name, theme));
      const contrast = (Math.max(text, surface) + 0.05) / (Math.min(text, surface) + 0.05);
      expect(contrast, name + " on " + background).toBeGreaterThanOrEqual(4.5);
    }
  }
});

it("uses approved kitchen sizes and semantic tokens in the new design styles", () => {
  const generated = new Map(design.size.tokens.map(({ name, value }) => [name, value]));
  expect(generated.get("touch-app")).toBe("64px");
  expect(generated.get("size-ingredient-number")).toBe("40px");
  expect(generated.get("size-timer-clock")).toBe("64px");
  expect(generated.get("size-step-copy")).toBe("26px");
  expect(color("background", "dark")).toBe("#1C1B17");
  expect(color("surface", "dark")).toBe("#2E2B25");
  expect(color("border", "dark")).toBe("#3D3930");
  for (const [name, value] of generated) expect(css).toContain(`--${name}: ${value};`);
  const styles = readFileSync(new URL("../app/kitchen.css", import.meta.url), "utf8");
  expect(styles).not.toMatch(/#[\da-f]{3,8}\b|\b(?:hsl|rgba?)\(/i);
  expect(styles).not.toMatch(/font-family:\s*(?!var\()/);
});
