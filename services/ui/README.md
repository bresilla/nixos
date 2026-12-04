# Shared site UI (`services/ui`)

Zero-dependency TypeScript + Bun design system and browser runtime consumed by all 10 web services on `hive`:
- **Python SSR services**: `cache`, `ci` (`build`), `status`, `net`, `search`, `work`
- **Third-party themed apps**: `gitea` (`git`), `id` (Kanidm), `s3` (RustFS), `vault` (Vaultwarden)

## Sources

- `src/tokens.ts`: design tokens (`--site-*`), SVG icon set, and canonical service catalog (`public` vs `overlay`).
- `src/css.ts` + `src/styles/`: generates `tokens.css`, `surfaces.css` (`--accent`), `surfaces-brand.css` (`--brand` for shadcn/`s3`), `palette.css`, `header.css`, `id-header.css`, and `base.css`.
- `src/runtime/`: TypeScript browser runtime compiled with `bun build` into `theme.js` (`BresillaUI`):
  - Cross-subdomain accent hue sync via `bresilla_hue` cookie (`Domain=.bresilla.com`), preserving intentional random-hue-on-reload.
  - Cross-subdomain zoom sync via the `bresilla_zoom` cookie (`Domain=.bresilla.com`). Use `Ctrl++`, `Ctrl+-`, or `Ctrl` + mouse wheel to change it, and `Ctrl+0` to reset. The browser’s own zoom menu still controls its per-site zoom.
  - Searchable service switcher opened by the site logo, `Ctrl+K`, or `⌘K`.
  - Shared `[data-copy]`, `[data-save]`, custom `.pick` selects, tinted SVG favicon, and `"page · site"` title normalizer.
- `src/build.ts`: deterministic build script invoked by `default.nix` (`pkgs.bun`, zero external npm packages).
- `site_ui.py` & `src/site-ui.ts`: thin SSR helpers for Python and Bun/TypeScript services.
- `dev/preview.ts`: local visual workbench for iterating on components and service shells without deploying to `hive`.

## Development & Checks

Run from `services/ui/`:

```sh
make dev        # local workbench at http://127.0.0.1:4173
make build      # nix-build bresilla-site-ui
make bun-test   # TypeScript unit tests (bun test)
make unit       # bun-test + Python multi-service smoke tests
make check      # full unit + Playwright browser suite across all 10 services
make hive-build # stage service sources to hive and build toplevel
```
