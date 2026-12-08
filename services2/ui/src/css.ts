import { TOKENS } from "./tokens";

export function renderTokensCss(): string {
  const lines = Object.entries(TOKENS).map(([name, value]) => `  --site-${name}: ${value};`);
  return `:root {\n${lines.join("\n")}\n}\n`;
}

/* Shared accent, contrast, light/dark scheme, and tinted surface tokens. */
export function renderSurfacesCss(accentVar = "--accent"): string {
  const v = `var(${accentVar})`;
  // The Y channel in XYZ is relative luminance. At 0.17913 black and white have equal contrast.
  const white = "round(up, 0.17913 - y, 1)";
  return `:root {
  ${accentVar}: hsl(var(--site-accent-hue) var(--site-accent-saturation) var(--site-accent-lightness));
  --site-accent: ${v};
  --on-accent: color(from ${v} xyz-d65 calc(0.95047 * ${white}) ${white} calc(1.08883 * ${white}));
  --accent-hover: color-mix(in srgb, ${v} 88%, rgb(from var(--on-accent) calc(255 - r) calc(255 - g) calc(255 - b)));
  --accent-ink: light-dark(oklch(from ${v} min(l, 0.46) c h), oklch(from ${v} max(l, 0.79) c h));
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
  --raised: color-mix(in srgb, ${v} var(--tint), light-dark(#fff, #161718));
  --field: color-mix(in srgb, ${v} var(--tint), light-dark(#fff, #191a1c));
  --menu-surface: color-mix(in srgb, ${v} var(--tint), light-dark(#f8f9fb, #191a1c));
  --menu-selected: color-mix(in srgb, ${v} 14%, var(--menu-surface));
  --popup-shadow: 0 8px 24px light-dark(rgb(20 30 40 / 16%), rgb(0 0 0 / 40%));
  --panel: color-mix(in srgb, ${v} calc(var(--tint) * 2), light-dark(#f1f3f5, #1b1c1e));
  --line: color-mix(in srgb, ${v} 25%, light-dark(#d0d7de, #3f4248));
  --line-strong: color-mix(in srgb, ${v} 38%, light-dark(#a6b0bd, #555a61));
  --site-header-bg: color-mix(in srgb, ${v} calc(var(--tint) * 2.5), light-dark(#f6f7fa, #18191b));
  --site-band-bg: color-mix(in srgb, ${v} calc(var(--tint) * 1.5), light-dark(#f9fafb, #1a1b1e));
  --hover: color-mix(in srgb, ${v} var(--site-hover-tint), transparent);
  --s1: calc(var(--site-space) * 0.5);
  --s2: var(--site-space);
  --s3: calc(var(--site-space) * 1.5);
  --s4: calc(var(--site-space) * 2);
  --s5: calc(var(--site-space) * 3);
  --s6: calc(var(--site-space) * 4);
  --s7: calc(var(--site-space) * 6);
  --s8: calc(var(--site-space) * 8);
  --ok: light-dark(#176530, #83d89a);
  --warn: light-dark(#815300, #f1c268);
  --bad: light-dark(#ac2933, #ff9298);
}
`;
}
