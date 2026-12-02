import { TOKENS } from "./tokens";

export function renderTokensCss(): string {
  const lines = Object.entries(TOKENS).map(([name, value]) => `  --site-${name}: ${value};`);
  return `:root {\n${lines.join("\n")}\n}\n`;
}

/* Shared accent, contrast, light/dark scheme, and tinted surface tokens. */
export function renderSurfacesCss(accentVar = "--accent"): string {
  const v = `var(${accentVar})`;
  return `:root {
  ${accentVar}: hsl(var(--site-accent-hue) var(--site-accent-saturation) var(--site-accent-lightness));
  --site-accent: ${v};
  --on-accent: oklch(from ${v} clamp(0, (0.72 - l) * 1000, 1) 0 0);
  --accent-ink: light-dark(oklch(from ${v} min(l, 0.5) c h), oklch(from ${v} max(l, 0.74) c h));
  --bg: var(--site-light-bg);
  --fg: var(--site-light-fg);
  --mute: var(--site-light-mute);
  --tint: var(--site-light-tint);
  color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: var(--site-dark-bg);
    --fg: var(--site-dark-fg);
    --mute: var(--site-dark-mute);
    --tint: var(--site-dark-tint);
  }
}
[data-bs-theme="light"], .theme_light, .light {
  --bg: var(--site-light-bg);
  --fg: var(--site-light-fg);
  --mute: var(--site-light-mute);
  --tint: var(--site-light-tint);
  color-scheme: light;
}
[data-bs-theme="dark"], .theme_dark, .dark {
  --bg: var(--site-dark-bg);
  --fg: var(--site-dark-fg);
  --mute: var(--site-dark-mute);
  --tint: var(--site-dark-tint);
  color-scheme: dark;
}
:root, [data-bs-theme="light"], [data-bs-theme="dark"], .theme_light, .theme_dark, .light, .dark {
  --page: color-mix(in srgb, ${v} var(--tint), var(--bg));
  --raised: color-mix(in srgb, ${v} calc(var(--tint) * 1.6), var(--bg));
  --panel: color-mix(in srgb, ${v} calc(var(--tint) * 2.5), var(--bg));
  --line: color-mix(in srgb, ${v} 22%, transparent);
  --line-strong: color-mix(in srgb, ${v} 45%, transparent);
  --hover: color-mix(in srgb, ${v} var(--site-hover-tint), transparent);
  --s1: calc(var(--site-space) * 0.5);
  --s2: var(--site-space);
  --s3: calc(var(--site-space) * 1.5);
  --s4: calc(var(--site-space) * 2);
  --s5: calc(var(--site-space) * 3);
  --s6: calc(var(--site-space) * 4);
  --s7: calc(var(--site-space) * 6);
  --s8: calc(var(--site-space) * 8);
  --ok: #2e9d4a;
  --warn: #d99a1e;
  --bad: #d33;
}
`;
}
