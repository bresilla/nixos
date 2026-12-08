const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.SITE_PLAYWRIGHT);
const { PNG } = require(path.join(process.env.SITE_PLAYWRIGHT, 'lib/utilsBundle.js'));

const uiDir = path.resolve(__dirname, '..');
const siteUi = path.resolve(process.env.SITE_UI || path.join(uiDir, 'result'));
const servicesDir = path.resolve(uiDir, '..');

(async () => {
  const browser = await chromium.launch({ channel: 'chromium', args: ['--disable-gpu'] });
  try {
    const pages = JSON.parse(fs.readFileSync(path.join(uiDir, 'artifacts/pages.json'), 'utf8'));
    const cacheHtml = pages.find((p) => p.name === 'cache').html;
    const workHtml = pages.find((p) => p.name === 'work').html;
    const themeJs = fs.readFileSync(path.join(siteUi, 'theme.js'), 'utf8');
    const tokensCss = fs.readFileSync(path.join(siteUi, 'tokens.css'), 'utf8');
    const surfacesCss = fs.readFileSync(path.join(siteUi, 'surfaces.css'), 'utf8');
    const surfacesBrandCss = fs.readFileSync(path.join(siteUi, 'surfaces-brand.css'), 'utf8');
    const paletteCss = fs.readFileSync(path.join(siteUi, 'palette.css'), 'utf8');
    const idHeaderCss = fs.readFileSync(path.join(siteUi, 'id-header.css'), 'utf8');
    const navigationCss = fs.readFileSync(path.join(servicesDir, '../packages/shared/service-navigation.css'), 'utf8');
    const palettePage = await browser.newPage();
    await palettePage.setContent('<style>' + tokensCss + surfacesCss + '</style><button>Apply</button>');
    for (const scheme of ['light', 'dark']) {
      await palettePage.emulateMedia({ colorScheme: scheme });
      const failures = await palettePage.evaluate(() => {
        const probe = document.querySelector('button');
        const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const luminance = token => {
          probe.style.color = 'var(--' + token + ')';
          ctx.fillStyle = getComputedStyle(probe).color;
          ctx.fillRect(0, 0, 1, 1);
          const channels = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map(byte => {
            const value = byte / 255;
            return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
        };
        const failures = [];
        for (let hue = 0; hue < 360; hue += 5) {
          document.documentElement.style.setProperty('--accent', 'hsl(' + hue + ' 65% 50%)');
          const pairs = [['on-accent', 'accent'], ['on-accent', 'accent-hover'], ['mute', 'panel'], ['accent-ink', 'menu-selected'],
            ...['ok', 'warn', 'bad'].map(token => [token, 'raised'])];
          for (const [ink, surface] of pairs) {
            const a = luminance(ink), b = luminance(surface);
            const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
            if (ratio < 4.5) failures.push({ hue, ink, surface, ratio });
          }
        }
        return failures;
      });
      assert.deepEqual(failures, [], scheme + ' theme text contrast');
    }
    await palettePage.close();
    const logo = fs
      .readFileSync(path.join(siteUi, 'logo.svg'), 'utf8')
      .split('?>')
      .pop()
      .replace(/fill="#[0-9a-fA-F]+"/g, 'fill="currentColor"');

    // 1. Cross-subdomain cookie sync + intentional random hue on reload.
    {
      const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
      await context.addInitScript(() => {
        let calls = 0;
        const seq = [0.25, 0.75, 0.5];
        Math.random = () => seq[Math.min(calls++, seq.length - 1)];
      });
      await context.route('https://*.bresilla.com/**', (r) => {
        const host = new URL(r.request().url()).hostname;
        return r.fulfill({ contentType: 'text/html', body: host.startsWith('work.') ? workHtml : cacheHtml });
      });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));

      await page.goto('https://cache.bresilla.com/');
      assert.equal(await page.evaluate(() => BresillaUI.accent()), 'hsl(90 65% 50%)');
      const cookies = await context.cookies('https://cache.bresilla.com');
      const hueCookie = cookies.find((c) => c.name === 'bresilla_hue');
      assert(hueCookie && hueCookie.value === '90' && hueCookie.domain === '.bresilla.com', 'shared domain cookie');

      // Navigating across subdomains preserves the current roll.
      await page.goto('https://work.bresilla.com/');
      assert.equal(await page.evaluate(() => BresillaUI.accent()), 'hsl(90 65% 50%)');

      // Re-rolling the accent updates the favicon live.
      await page.reload();
      await page.evaluate(() => {
        Math.random = () => 0.6;
      });
      const beforeIcon = await page.locator('link[rel="icon"]').last().getAttribute('href');
      await page.locator('.site-switch-btn').click();
      await page.locator('[role="dialog"]').waitFor({ state: 'visible' });
      assert.equal(await page.locator('.site-palette-item[href="https://gate.bresilla.com/"]').count(), 1);
      const filter = page.getByRole('combobox', { name: 'Find a service' });
      await page.keyboard.press('ArrowUp');
      assert.equal(await filter.getAttribute('aria-activedescendant'), 'site-option-vault');
      await page.keyboard.press('Shift+Tab');
      assert(await page.locator('#site-option-vault').evaluate(el => el === document.activeElement));
      await page.keyboard.press('Tab');
      assert(await filter.evaluate(el => el === document.activeElement));
      const backdrop = page.locator('.site-palette-backdrop');
      assert.equal(await backdrop.evaluate(el => getComputedStyle(el).backdropFilter), 'none');
      assert.equal(await backdrop.evaluate(el => getComputedStyle(el, '::before').opacity), '0.45');
      await page.evaluate(() => BresillaUI.zoom(1.5));
      const panel = await page.locator('.site-palette').boundingBox();
      assert(panel && panel.y >= 0 && panel.y + panel.height <= page.viewportSize().height);
      await page.evaluate(() => BresillaUI.zoom(1));
      await page.setViewportSize({width: 320, height: 480});
      await page.evaluate(() => BresillaUI.zoom(2));
      assert(await page.locator('.site-palette-list').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await page.evaluate(() => BresillaUI.zoom(1));
      await page.setViewportSize({width: 1280, height: 900});
      assert.equal(await page.locator('.site-palette-here').textContent(), 'here');
      assert.equal(await page.locator('.site-palette button').count(), 0);
      await page.evaluate(() => BresillaUI.reroll());
      assert.equal(await page.evaluate(() => BresillaUI.accent()), 'hsl(216 65% 50%)');
      const afterIcon = await page.locator('link[rel="icon"]').last().getAttribute('href');
      assert.notEqual(beforeIcon, afterIcon, 'reroll updates favicon');

      // Filter and close with Escape, then toggle with Ctrl+K.
      await filter.fill('no matching service xyz');
      assert.equal(await filter.getAttribute('aria-activedescendant'), null);
      await page.keyboard.press('Tab');
      assert(await filter.evaluate(el => el === document.activeElement));
      await filter.fill('vault');
      assert.equal(await page.locator('.site-palette-item').count(), 1);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.site-palette-backdrop').isVisible(), false);
      await page.keyboard.press('Control+k');
      assert.equal(await page.locator('.site-palette-backdrop').isVisible(), true);
      await page.keyboard.press('Escape');

      // Zoom syncs across subdomains and survives reload.
      const peer = await context.newPage();
      await peer.goto('https://cache.bresilla.com/');
      await page.keyboard.press('Control+=');
      assert.equal(await page.evaluate(() => BresillaUI.zoom()), 1.05);
      assert.equal(await page.evaluate(() => document.documentElement.style.zoom), '1.05');
      const zoomCookie = (await context.cookies('https://work.bresilla.com')).find((c) => c.name === 'bresilla_zoom');
      assert(zoomCookie && zoomCookie.value === '1.05' && zoomCookie.domain === '.bresilla.com', 'shared zoom cookie');
      await peer.bringToFront();
      await peer.waitForFunction(() => document.documentElement.style.zoom === '1.05');
      await peer.keyboard.press('Control+-');
      await page.bringToFront();
      await page.waitForFunction(() => !document.documentElement.style.zoom);
      await page.mouse.move(200, 200);
      await page.keyboard.down('Control');
      await page.mouse.wheel(0, -100);
      await page.keyboard.up('Control');
      await page.waitForFunction(() => document.documentElement.style.zoom === '1.05');
      await peer.bringToFront();
      await peer.waitForFunction(() => document.documentElement.style.zoom === '1.05');
      await peer.mouse.move(200, 200);
      await peer.keyboard.down('Control');
      await peer.mouse.wheel(0, 100);
      await peer.keyboard.up('Control');
      await peer.waitForFunction(() => !document.documentElement.style.zoom);
      await page.bringToFront();
      await page.waitForFunction(() => !document.documentElement.style.zoom);
      await page.keyboard.press('Control+=');
      await peer.close();
      await page.goto('https://cache.bresilla.com/');
      assert.equal(await page.evaluate(() => BresillaUI.zoom()), 1.05);
      await page.reload();
      assert.equal(await page.evaluate(() => BresillaUI.zoom()), 1.05);
      await page.keyboard.press('Control+=');
      assert.equal(await page.evaluate(() => BresillaUI.zoom()), 1.1);
      await page.keyboard.press('Control+0');
      assert.equal(await page.evaluate(() => BresillaUI.zoom()), 1);
      await page.setViewportSize({width: 900, height: 800});
      const sectionsToggle = page.getByRole('button', {name: 'Main navigation'});
      await page.evaluate(() => BresillaUI.zoom(1.5));
      assert.equal(await sectionsToggle.isVisible(), true);
      await sectionsToggle.click();
      assert.equal(await page.locator('#site-sections').isVisible(), true);
      await page.keyboard.press('Escape');
      await page.setViewportSize({width: 700, height: 800});
      await page.evaluate(() => BresillaUI.zoom(0.7));
      assert.equal(await sectionsToggle.isVisible(), false);
      assert.equal(await page.locator('#site-sections').isVisible(), true);
      await page.setViewportSize({width: 1280, height: 900});
      await page.keyboard.press('Control+0');

      // Shared clipboard [data-copy] and custom .pick select.
      await page.evaluate(() => {
        const pre = document.createElement('pre');
        pre.id = 'copy-fixture';
        pre.textContent = 'nix copy --from example';
        const btn = document.createElement('button');
        btn.dataset.copy = pre.id;
        btn.textContent = 'Copy';
        document.querySelector('main').append(pre, btn);
      });
      await page.getByRole('button', { name: 'Copy', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[data-copy]').classList.contains('done'));
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'nix copy --from example');

      await page.locator('.pick-button').first().click();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => document.querySelector('select').value), 'b');

      // XSS safety in BresillaUI.header.
      const escaped = await page.evaluate(() => {
        const header = BresillaUI.header({
          logo: '<svg></svg>',
          name: '<&>',
          home: '/?a="<&',
          className: 'site" onmouseover="x',
        });
        return {
          name: header.querySelector('a').textContent,
          home: header.querySelector('a').getAttribute('href'),
          handler: header.getAttribute('onmouseover'),
        };
      });
      assert.deepEqual(escaped, { name: '<&>', home: '/?a="<&', handler: null });
      assert.deepEqual(errors, []);
      await context.close();
    }

    // 2. Verify reload rolls a distinct hue when Math.random varies across loads.
    {
      const context = await browser.newContext();
      await context.route('https://cache.bresilla.com/**', (r) => r.fulfill({ contentType: 'text/html', body: cacheHtml }));
      const page = await context.newPage();
      await page.goto('https://cache.bresilla.com/');
      await page.evaluate(() => {
        document.cookie = 'bresilla_hue=137; Path=/; Domain=.bresilla.com; SameSite=Lax; Secure';
        localStorage.setItem('accent-hue', '137');
      });
      await page.goto('https://cache.bresilla.com/next');
      assert.equal(await page.evaluate(() => BresillaUI.accent()), 'hsl(137 65% 50%)');
      await context.addInitScript(() => {
        Math.random = () => 0.1;
      });
      await page.reload();
      assert.equal(await page.evaluate(() => BresillaUI.accent()), 'hsl(36 65% 50%)');
      await context.close();
    }

    // 3. Blocked localStorage resilience + all 6 Python services across light/dark and desktop/mobile.
    for (const specimen of pages) {
      for (const colorScheme of ['light', 'dark']) {
        for (const width of [1280, 390]) {
          const context = await browser.newContext({ colorScheme, viewport: { width, height: 900 } });
          await context.addInitScript(() => {
            Object.defineProperty(window, 'localStorage', { get() { throw Error('blocked'); } });
          });
          await context.route('https://ui.test/**', (r) => r.fulfill({ contentType: 'text/html', body: specimen.html }));
          const page = await context.newPage();
          const errors = [];
          page.on('pageerror', (e) => errors.push(e.message));
          await page.goto('https://ui.test/');
          await page.locator('link[rel="icon"]').last().waitFor({ state: 'attached' });
          const headerBox = await page.locator('header').boundingBox();
          assert.equal(headerBox?.height, 51, `${specimen.name} header height`);
          assert(headerBox.width <= width + 1, `${specimen.name} header overflow at ${width}`);
          const band = page.locator('.band').first();
          for (const scale of [0.7, 1, 1.5]) {
            await page.evaluate(value => BresillaUI.zoom(value), scale);
            const box = await band.boundingBox();
            const y = Math.ceil(box.y) + 2;
            const strip = PNG.sync.read(await page.screenshot({clip: {x: 0, y, width, height: 1}}));
            const pixel = x => strip.data.subarray(x * 4, x * 4 + 3);
            const inside = pixel(Math.ceil(box.x) + 1);
            for (const x of [0, width - 1]) {
              assert(pixel(x).every((channel, i) => Math.abs(channel - inside[i]) <= 2),
                `${specimen.name} band edge at x=${x}, scale=${scale}`);
            }
            if (specimen.name === 'search') {
              const head = await page.locator('.qband .head').boundingBox();
              const input = await page.getByRole('searchbox').boundingBox();
              const submit = await page.getByRole('search').getByRole('button', {name: 'Search'}).boundingBox();
              const tab = await page.locator('.qband .tabs a').first().boundingBox();
              assert(Math.abs(head.height - 42 * scale) < 1);
              assert(Math.abs(input.height - 32 * scale) < 1);
              assert.equal(submit.height, input.height);
              assert(Math.abs(tab.y - 93 * scale) < 1);
              assert(Math.abs(tab.height - 40 * scale) < 1);
            }
          }
          await page.evaluate(() => BresillaUI.resetZoom());
          const nav = page.locator('#site-sections');
          if (width === 390 && await nav.locator('a').count()) {
            const toggle = page.getByRole('button', {name:'Main navigation'});
            assert.equal(await nav.isVisible(), false);
            await toggle.click();
            assert.equal(await nav.isVisible(), true);
            await page.keyboard.press('Escape');
            assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
            assert.equal(await toggle.evaluate(el => el === document.activeElement), true);
          }
          assert.deepEqual(errors, [], `${specimen.name} ${colorScheme} ${width}`);
          await context.close();
        }
      }
    }

    // 4. Third-party adapter smoke tests: id, gitea, vault, s3.
    // id (Kanidm)
    {
      const idAdapter = fs
        .readFileSync(path.join(servicesDir, 'id/hue.js'), 'utf8')
        .replaceAll('@VERSION@', 'fixture')
        .replaceAll('@LOGO@', JSON.stringify(logo));
      const idCss = tokensCss + surfacesCss + idHeaderCss + fs.readFileSync(path.join(servicesDir, 'id/override.css'), 'utf8');
      for (const role of ['anonymous', 'viewer', 'admin']) {
        const context = await browser.newContext();
        const nav =
          role === 'anonymous'
            ? ''
            : `<nav class="navbar"><div class="navbar-nav"><a class="nav-link" href="/ui/apps"><i data-feather="grid"></i>Applications</a><a class="nav-link" href="/ui/profile">Profile</a>${role === 'admin' ? '<a class="nav-link" href="/ui/admin">Administration</a>' : ''}</div><div class="navbar-nav ms-md-auto"><a class="nav-link" href="/ui/logout">Sign out</a></div></nav>`;
        await context.route('https://id.bresilla.com/**', (r) => {
          const p = new URL(r.request().url()).pathname;
          if (p === '/v1/self') return r.fulfill({ json: { youare: { attrs: { name: ['alice'] } } } });
          if (p === '/pkg/override.css') return r.fulfill({ contentType: 'text/css', body: idCss });
          return r.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><head><meta charset="utf-8"><title>Apps | Kanidm</title><link rel="icon" href="data:image/svg+xml,"></head><body>${nav}<img class="oauth2-img" src="/pkg/img/logo-square.svg"><script>${themeJs}\n${idAdapter}</script></body>`,
          });
        });
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto('https://id.bresilla.com/ui/apps');
        if (role !== 'anonymous') {
          await page.getByLabel('alice account').click();
          await page.locator('header.site .who span').waitFor();
          await page.keyboard.press('Escape');
        }
        assert.equal(await page.locator('nav.navbar').count(), 0);
        assert.equal(await page.title(), 'Apps · id');
        await page.locator('header.site .site-switch-btn').click();
        assert.equal(await page.locator('.site-palette-backdrop').isVisible(), true);
        assert.deepEqual(errors, []);
        await context.close();
      }
    }

    // gitea
    {
      const giteaCss = tokensCss + surfacesCss + paletteCss + fs.readFileSync(path.join(servicesDir, 'gitea/theme.css'), 'utf8');
      const context = await browser.newContext();
      await context.route('https://git.bresilla.com/**', (r) => {
        const p = new URL(r.request().url()).pathname;
        if (p.endsWith('logo.svg')) return r.fulfill({ contentType: 'image/svg+xml', body: logo });
        return r.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: `<!doctype html><head><meta charset="utf-8"><link rel="icon" href="/img/logo.svg"><script>${themeJs}\nBresillaUI.init({anchor:"#navbar-logo"});fetch("/img/logo.svg").then(r=>r.text()).then(s=>BresillaUI.icon(s,{blob:true}));</script><style>${giteaCss}</style></head><body><nav id="navbar"><div class="navbar-left"><a id="navbar-logo" class="item" href="/"><img src="/img/logo.svg"></a><a class="item" href="/explore/repos">Explore</a></div></nav></body>`,
        });
      });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto('https://git.bresilla.com/');
      assert.equal(await page.locator('#navbar .site-logo.site-switch-btn img').count(), 1);
      assert.equal(await page.locator('#navbar-logo img').count(), 0);
      await page.locator('#navbar .site-logo.site-switch-btn').click();
      assert.equal(await page.locator('.site-palette-backdrop').isVisible(), true);
      assert.deepEqual(errors, []);
      await context.close();
    }

    // vault
    {
      const vaultAdapter = fs
        .readFileSync(path.join(servicesDir, 'vault/adapter.js'), 'utf8')
        .replaceAll('@LOGO@', JSON.stringify(logo));
      const vaultCss = tokensCss + surfacesCss + idHeaderCss + navigationCss + fs.readFileSync(path.join(servicesDir, 'vault/vault.css'), 'utf8');
      const navigation = fs.readFileSync(path.join(servicesDir, 'vault/navigation.js'), 'utf8');
      const context = await browser.newContext();
      await context.route('https://vault.bresilla.com/**', (r) =>
        r.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: `<!doctype html><html class="theme_dark"><head><meta charset="utf-8"><title>Vault | Vaultwarden Web</title><link rel="icon" href="data:image/svg+xml,"><style>${vaultCss}</style></head><body><app-root><main><h1>My Vault</h1></main></app-root><script>${themeJs}\n${vaultAdapter}\n${navigation}</script></body></html>`,
        }),
      );
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto('https://vault.bresilla.com/');
      assert.equal(await page.title(), 'Vault · vault');
      const tripletBefore = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--color-primary-600').trim());
      assert(/^\d+ \d+ \d+$/.test(tripletBefore), `expected RGB triplet, got "${tripletBefore}"`);
      const sections = page.getByRole('navigation', { name: 'Vault sections' });
      assert.equal(await sections.getByRole('link').count(), 0);
      const dialogFits = await page.evaluate(() => {
        const pane = document.createElement('div');
        pane.className = 'cdk-overlay-pane';
        pane.innerHTML = '<bit-dialog style="display:flex;flex-direction:column;height:240px">' +
          '<section style="display:flex;flex-direction:column"><div style="overflow:auto"><div style="height:600px"></div></div>' +
          '<footer style="flex:none;height:40px"><button>Save</button></footer></section></bit-dialog>';
        document.body.append(pane);
        const content = pane.querySelector('section > div');
        const fits = pane.querySelector('footer').getBoundingClientRect().bottom <= pane.getBoundingClientRect().bottom
          && content.scrollHeight > content.clientHeight;
        pane.remove();
        return fits;
      });
      assert.ok(dialogFits, 'long Vault forms scroll above the action footer');
      await page.locator('app-root').evaluate(root => {
        root.innerHTML = `<bit-layout><div class="tw-grid" style="grid-template-columns: 220px 1fr">
          <bit-side-nav><bit-nav-group>
            <a data-testid="nav-item-interactive" href="#/settings">Settings</a>
            <div role="group"><a data-testid="nav-item-interactive" href="#/settings/security">Security</a></div>
          </bit-nav-group></bit-side-nav><main id="main-content">
          <app-header><app-account-menu><button>Account</button></app-account-menu></app-header>
          </main></div></bit-layout>`;
      });
      await sections.getByRole('link', { name: 'Settings' }).click();
      const security = page.getByRole('navigation', { name: 'Settings pages' }).getByRole('link', { name: 'Security' });
      await security.click();
      await page.waitForSelector('.service-tab-row [aria-current="page"]');
      assert.equal(await security.getAttribute('aria-current'), 'page');
      assert.equal(await page.locator('bit-side-nav').isVisible(), false);
      assert.equal(await page.locator('header.site app-account-menu button').textContent(), 'Account');
      await page.locator('app-root').evaluate(root => root.replaceChildren());
      await sections.getByRole('link').waitFor({ state: 'detached' });
      assert.equal(await page.locator('header.site app-account-menu').count(), 0);
      await page.locator('header.site .site-switch-btn').click();
      assert.equal(await page.locator('.site-palette-backdrop').isVisible(), true);
      assert.deepEqual(errors, []);
      await context.close();
    }

    // s3
    {
      const s3Adapter = fs
        .readFileSync(path.join(servicesDir, 's3/theme/adapter.js'), 'utf8')
        .replaceAll('@LOGO@', JSON.stringify(logo));
      const s3Css = tokensCss + surfacesBrandCss + idHeaderCss + navigationCss + fs.readFileSync(path.join(servicesDir, 's3/theme/console.css'), 'utf8');
      const context = await browser.newContext();
      await context.route('https://storage.bresilla.com/**', (r) =>
        r.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: `<!doctype html><html class="dark"><head><meta charset="utf-8"><title>RustFS Console</title><link rel="icon" href="data:image/svg+xml,"><style>${s3Css}</style><script>${themeJs}\n${s3Adapter}</script></head><body><header class="site"><button type="button" class="site-logo site-switch-btn" data-site-switcher>${logo}</button><a href="/">storage</a></header><main><h1>Buckets</h1></main></body></html>`,
        }),
      );
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto('https://storage.bresilla.com/');
      await page.waitForFunction(() => document.title === 'Buckets · storage');
      const portalRadii = await page.evaluate(() => {
        const dialog = document.createElement('div');
        dialog.dataset.slot = 'dialog-content';
        const input = document.createElement('input');
        input.dataset.slot = 'input';
        dialog.append(input);
        document.body.append(dialog);
        const radii = [dialog, input].map(el => getComputedStyle(el).borderTopLeftRadius);
        dialog.remove();
        return radii;
      });
      assert.deepEqual(portalRadii, ['12px', '8px']);
      const menuPositioning = await page.evaluate(async () => {
        const portal = document.createElement('div');
        portal.setAttribute('data-base-ui-portal', '');
        portal.innerHTML = '<div role="presentation" style="position:absolute"><div role="menu"><button role="menuitem">Download</button></div></div>';
        document.body.append(portal);
        const positioner = portal.firstElementChild;
        const keys = [];
        portal.addEventListener('keydown', event => keys.push(event.key));
        const positionedByBody = positioner.offsetParent === document.body && getComputedStyle(document.body).position === 'relative';
        positioner.setAttribute('data-anchor-hidden', '');
        await Promise.resolve();
        positioner.removeAttribute('data-anchor-hidden');
        await Promise.resolve();
        portal.remove();
        return { positionedByBody, keys };
      });
      assert.deepEqual(menuPositioning, { positionedByBody: true, keys: ['Escape'] });
      await page.setViewportSize({ width: 320, height: 900 });
      const loginFits = await page.evaluate(() => {
        const login = document.createElement('div');
        login.className = 'console-ui site-login';
        login.innerHTML = '<div class="site-login-card"><div style="display:grid"><button data-slot="button">Sign in with DepartmentOfInteroperabilityAndServices</button></div></div>';
        document.body.append(login);
        BresillaUI.zoom(1.5);
        const button = login.querySelector('button');
        const box = button.getBoundingClientRect();
        const card = login.firstElementChild.getBoundingClientRect();
        const fits = box.left >= card.left && box.right <= card.right && card.right <= innerWidth
          && button.scrollWidth <= button.clientWidth && button.scrollHeight <= button.clientHeight;
        login.remove();
        BresillaUI.zoom(1);
        return fits;
      });
      assert(loginFits, 'storage provider label fits the sign-in card at mobile zoom');
      const props = await page.evaluate(() => ({
        brand: document.documentElement.style.getPropertyValue('--brand'),
        accentInline: document.documentElement.style.getPropertyValue('--accent'),
      }));
      assert(props.brand.startsWith('hsl('), 's3 sets --brand');
      assert.equal(props.accentInline, '', 's3 leaves shadcn --accent unset inline');
      await page.locator('header.site .site-switch-btn').click();
      assert.equal(await page.locator('.site-palette-backdrop').isVisible(), true);
      assert.deepEqual(errors, []);
      await context.close();
    }

    fs.writeFileSync(
      path.join(uiDir, 'artifacts/behavior-report.json'),
      JSON.stringify({
        crossSubdomainCookie: 'passed',
        reloadReroll: 'passed',
        switcherPalette: 'passed',
        clipboardAndSelects: 'passed',
        pythonServices: pages.length,
        thirdPartyAdapters: ['id', 'gitea', 'vault', 's3'],
      }, null, 2),
    );
    console.log('SHARED_UI_BEHAVIOR_OK');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
