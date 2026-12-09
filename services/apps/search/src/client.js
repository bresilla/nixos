document.addEventListener("DOMContentLoaded", () => {
  const safeHttpUrl = (raw) => {
    try {
      const u = new URL(String(raw || ""), location.origin);
      return u.protocol === "http:" || u.protocol === "https:" ? u.href : "";
    } catch {
      return "";
    }
  };
  const csrfToken = () => document.querySelector('meta[name="csrf-token"]')?.content || "";
  const postJson = (path, payload) =>
    fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken() },
      credentials: "same-origin",
      body: JSON.stringify(payload),
    });

  const box = document.querySelector("form.q input[type=search]");
  const list = document.querySelector("form.q .suggest");
  let timer, chosen = -1;
  const show = (items) => {
    chosen = -1;
    list.innerHTML = "";
    for (const text of items.slice(0, 8)) {
      const li = document.createElement("li");
      li.textContent = text;
      li.onmousedown = (e) => { e.preventDefault(); box.value = text; box.form.submit(); };
      list.append(li);
    }
  };
  const mark = () => [...list.children].forEach((li, i) => li.classList.toggle("on", i === chosen));
  if (box && list) {
    box.addEventListener("input", () => {
      clearTimeout(timer);
      const q = box.value.trim();
      if (q.length < 2 || q.startsWith("!")) return show([]);
      timer = setTimeout(async () => {
        try {
          const r = await fetch("/ac?q=" + encodeURIComponent(q));
          const data = await r.json();
          if (box.value.trim() === q) show(data[1] || []);
        } catch (e) { show([]); }
      }, 140);
    });
    box.addEventListener("keydown", (e) => {
      const n = list.children.length;
      if (!n) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        chosen = (chosen + (e.key === "ArrowDown" ? 1 : n - 1 + (chosen < 0 ? 1 : 0))) % n;
        mark();
        box.value = list.children[chosen].textContent;
      } else if (e.key === "Escape") show([]);
    });
    box.addEventListener("blur", () => setTimeout(() => show([]), 100));
  }
  document.querySelectorAll(".infobox .about").forEach((p) => p.addEventListener("click", () => p.classList.add("open")));
  const busy = () => document.body.classList.add("busy");
  document.querySelectorAll("form.q").forEach((f) => f.addEventListener("submit", busy));
  document.querySelectorAll('.tabs a, .filters a, .pages a, .related a, .did a').forEach((a) => a.addEventListener("click", busy));
  window.addEventListener("pageshow", () => document.body.classList.remove("busy"));
  document.querySelectorAll(".images img, .hit img, .vid img").forEach((img) => img.addEventListener("error", () => {
    if (img.closest(".images")) img.closest("a").remove(); else img.remove();
  }));
  document.querySelectorAll(".images a, .strip .row a").forEach((a) => {
    const img = a.querySelector("img");
    const fit = () => { if (img.naturalWidth && img.naturalHeight)
      a.style.setProperty("--ar", Math.max(.4, Math.min(img.naturalWidth / img.naturalHeight, 3)).toFixed(3)); };
    if (img.complete) fit(); else img.addEventListener("load", fit);
  });

  const tell = async (site, act) => {
    const r = await postJson("/sites", {site, act});
    if (!r.ok) throw new Error(r.status);
    return (await r.json()).act;
  };
  document.querySelectorAll(".rank button").forEach((b) => b.addEventListener("click", async (e) => {
    e.preventDefault();
    const box = b.closest(".rank"), site = box.dataset.site;
    const act = b.classList.contains("on") ? "clear" : b.dataset.act;
    let now;
    try { now = await tell(site, act); } catch (err) { return; }
    document.querySelectorAll(`.rank[data-site="${CSS.escape(site)}"]`).forEach((other) => {
      const h = other.closest(".hit");
      other.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x.dataset.act === now));
      h.classList.toggle("lowered", now === "lower");
      h.querySelector(".pin")?.remove();
      if (now === "raise") h.querySelector("h3").insertAdjacentHTML("beforeend", "<span class=pin>★ raised</span>");
      if (now === "block") { h.classList.add("gone"); setTimeout(() => h.remove(), 400); }
    });
  }));
  document.querySelectorAll(".site-row button").forEach((b) => b.addEventListener("click", async () => {
    const row = b.closest(".site-row");
    try { await tell(row.dataset.site, "clear"); row.remove(); } catch (err) {}
  }));

  const tiles = [...document.querySelectorAll(".images a")];
  let panel = null, shown = -1;
  const shut = () => { panel?.remove(); panel = null; tiles[shown]?.classList.remove("on"); shown = -1; document.body.classList.remove("peek"); };
  const open = (i) => {
    if (i < 0 || i >= tiles.length) return;
    tiles[shown]?.classList.remove("on");
    shown = i;
    const a = tiles[i];
    a.classList.add("on");
    a.scrollIntoView({block: "nearest", behavior: "smooth"});
    panel?.remove();
    panel = document.createElement("aside");
    panel.className = "preview";
    const similar = "/search?c=images&q=" + encodeURIComponent(a.title || "");
    panel.innerHTML = `<button class=close type=button title="Close (Esc)">✕</button><img class=big alt="">
      <h3></h3><div class=facts></div>
      <div class=acts><a class=go rel="noreferrer noopener">Visit page</a><a class=raw rel="noreferrer noopener">Open image</a><a class=sim>Similar</a></div>
      <div class=facts>More from these results</div><div class=more></div>`;
    const big = panel.querySelector(".big");
    big.src = a.querySelector("img").src;
    const full = new Image();
    full.onload = () => { big.src = full.src; };
    full.src = a.dataset.full;
    panel.querySelector("h3").textContent = a.title;
    panel.querySelector(".facts").textContent = [a.querySelector("span:last-child").textContent, a.dataset.facts].filter(Boolean).join(" · ");
    const goUrl = safeHttpUrl(a.href);
    const rawUrl = safeHttpUrl(a.dataset.raw);
    const goEl = panel.querySelector(".go");
    const rawEl = panel.querySelector(".raw");
    if (goUrl) goEl.href = goUrl; else goEl.remove();
    if (rawUrl) rawEl.href = rawUrl; else rawEl.remove();
    panel.querySelector(".sim").href = similar;
    const more = panel.querySelector(".more");
    tiles.slice(i + 1, i + 9).forEach((t, k) => {
      const m = document.createElement("img");
      m.src = t.querySelector("img").src;
      m.onclick = () => open(i + 1 + k);
      more.append(m);
    });
    panel.querySelector(".close").onclick = shut;
    document.body.append(panel);
    document.body.classList.add("peek");
  };
  tiles.forEach((a, i) => a.addEventListener("click", (e) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    shown === i ? shut() : open(i);
  }));
  document.addEventListener("keydown", (e) => {
    if (!panel || e.target.matches("input, textarea, select")) return;
    if (e.key === "Escape") shut();
    else if (e.key === "ArrowRight") { e.preventDefault(); open(shown + 1); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); open(shown - 1); }
  });

  const ai = document.querySelector(".ai");
  const askAI = () => {
    if (!ai || ai.classList.contains("on")) return;
    ai.classList.add("on", "busy");
    const said = ai.querySelector(".said"), cites = ai.querySelector(".cites");
    let text = "", urls = {};
    const draw = () => {
      said.textContent = "";
      for (const part of text.split(/(\[\d+\])/)) {
        const n = part.match(/^\[(\d+)\]$/);
        const citeUrl = n && safeHttpUrl(urls[n[1]]);
        if (citeUrl) {
          const a = document.createElement("a");
          a.href = citeUrl; a.textContent = `[${n[1]}]`; a.rel = "noreferrer noopener";
          said.append(a);
        } else said.append(part);
      }
    };
    const es = new EventSource("/answer?q=" + encodeURIComponent(ai.dataset.q));
    es.addEventListener("sources", (m) => {
      for (const s of JSON.parse(m.data)) {
        const srcUrl = safeHttpUrl(s.url);
        if (!srcUrl) continue;
        urls[s.n] = srcUrl;
        const li = document.createElement("li"), a = document.createElement("a");
        a.href = srcUrl; a.textContent = s.title; a.rel = "noreferrer noopener";
        li.append(a); cites.append(li);
      }
    });
    es.addEventListener("text", (m) => { text += JSON.parse(m.data); draw(); });
    es.addEventListener("done", (m) => { const note = JSON.parse(m.data); if (note) { text += (text ? "\n\n" : "") + note; draw(); }
      ai.classList.remove("busy"); es.close(); });
    es.onerror = () => { ai.classList.remove("busy"); es.close(); };
  };
  ai?.querySelector(".ask").addEventListener("click", askAI);
  if (ai?.dataset.auto) askAI();

  let reading = null;
  const closeRead = () => { reading?.remove(); reading = null; };
  const read = async (url) => {
    closeRead();
    reading = document.createElement("aside");
    reading.className = "preview text";
    reading.innerHTML = '<button class=close type=button title="Close (Esc)">✕</button><div class=mute>Reading…</div>';
    reading.querySelector(".close").onclick = closeRead;
    document.body.append(reading);
    const panel = reading;
    try {
      const got = await (await fetch("/read.json?url=" + encodeURIComponent(url))).json();
      if (panel !== reading) return;
      const art = document.createElement("article"); art.className = "reader";
      const line = (tag, text, cls) => { const el = document.createElement(tag); el.textContent = text; if (cls) el.className = cls; art.append(el); return el; };
      if (got.error) { line("div", "Could not read it: " + got.error, "mute"); }
      else {
        line("div", got.site, "where"); line("h2", got.title);
        const origUrl = safeHttpUrl(got.url);
        if (origUrl) { const o = line("a", "open the original →", "orig"); o.href = origUrl; o.rel = "noreferrer noopener"; }
        const tags = {h: "h3", li: "li", pre: "pre", q: "blockquote", p: "p"};
        for (const [t, s] of got.blocks) line(tags[t] || "p", s);
        if (!got.blocks.length) line("div", "No readable text on this page.", "mute");
      }
      reading.querySelector(".mute")?.remove();
      reading.append(art);
    } catch (err) { reading.querySelector(".mute").textContent = "Could not read it."; }
  };
  document.querySelectorAll("a.tool[data-read]").forEach((a) => a.addEventListener("click", (e) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault(); read(a.dataset.read);
  }));

  document.querySelectorAll("[data-hist]").forEach((b) => b.addEventListener("click", async () => {
    const r = await postJson("/history", {act: b.dataset.hist, q: b.dataset.q || ""});
    if (!r.ok) return;
    if (b.dataset.hist === "forget") b.closest(".chip").remove(); else location.reload();
  }));

  const logoBox = document.querySelector(".home .mark.big");
  const svg = logoBox?.querySelector("svg");
  if (svg) {
    const COLS = 55, ROWS = 46, CELL = 4;
    const art = new Image();
    const src = new XMLSerializer().serializeToString(svg).replace(/fill="[^"]*"/g, 'fill="#000"');
    art.onload = () => {
      const probe = document.createElement("canvas");
      probe.width = COLS * 10; probe.height = ROWS * 10;
      const pc = probe.getContext("2d");
      pc.drawImage(art, 0, 0, probe.width, probe.height);
      const alpha = pc.getImageData(0, 0, probe.width, probe.height).data;
      const cells = [];
      for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++)
        if (alpha[((y * 10 + 5) * probe.width + x * 10 + 5) * 4 + 3] > 128) cells.push({x, y});
      if (!cells.length) return;
      const canvas = document.createElement("canvas");
      canvas.width = COLS * CELL; canvas.height = ROWS * CELL;
      canvas.setAttribute("role", "img"); canvas.setAttribute("aria-label", "search");
      svg.replaceWith(canvas);
      const g = canvas.getContext("2d");
      const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
      const on = new Uint8Array(COLS * ROWS);
      for (const c of cells) on[c.y * COLS + c.x] = 1;
      const colour = (v) => { const s = document.createElement("i"); s.style.color = `var(${v})`; document.body.append(s);
        const m = getComputedStyle(s).color.match(/\d+/g) || [200, 200, 200]; s.remove(); return m.slice(0, 3).map(Number); };
      const rgb = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
      const seeded = (seed) => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
      const DECODE = 1.5, HOLD = 3.8, COLLAPSE = 1.3, OFF = .6, LOOP = DECODE + HOLD + COLLAPSE + OFF;
      const STEPS = [10, 8, 6, 4, 3, 2, 2, 1];
      const lit = (x, y, b) => {
        if (x < 0 || x >= COLS || y < 0 || y >= ROWS) return false;
        if (b > 1) { x = Math.min(COLS - 1, Math.floor(x / b) * b + (b >> 1)); y = Math.min(ROWS - 1, Math.floor(y / b) * b + (b >> 1)); }
        return on[y * COLS + x] === 1;
      };
      let theme = null, themed = -1;
      const draw = (now) => {
        if (!theme || now - themed > 1000) { const a = colour("--accent"); theme = [colour("--fg"), a, a.map((v) => 255 - v)]; themed = now; }
        const [ink, hot, cold] = theme;
        const t = still ? DECODE + .5 : (now / 1000) % LOOP;
        const r = seeded(Math.floor(now / 66));
        let b = 1, power = 0, show = 1;
        if (t < DECODE) {
          const p = t / DECODE;
          b = STEPS[Math.min(STEPS.length - 1, Math.floor(p * STEPS.length))]; power = 1 - p * .85; show = p < .12 ? r() * .6 : 1;
        } else if (t < DECODE + HOLD) {
          const beat = Math.floor((t - DECODE) / .9), phase = ((t - DECODE) % .9);
          const fires = seeded(beat * 977)() < .6;
          power = fires && phase < .14 ? .35 + r() * .35 : 0;
        } else if (t < DECODE + HOLD + COLLAPSE) {
          const p = (t - DECODE - HOLD) / COLLAPSE;
          b = STEPS[Math.max(0, STEPS.length - 1 - Math.floor(p * STEPS.length))]; power = .2 + p * .8; show = p > .82 ? r() * .7 : 1;
        } else show = 0;
        const shift = new Int8Array(ROWS);
        const bands = power ? Math.round(power * 5 * r()) + (power > .3 ? 1 : 0) : 0;
        for (let i = 0; i < bands; i++) {
          const y0 = Math.floor(r() * ROWS), h = 1 + Math.floor(r() * 6), dx = Math.round((r() * 2 - 1) * (2 + power * 8));
          for (let y = y0; y < Math.min(ROWS, y0 + h); y++) shift[y] = dx;
        }
        const split = power ? Math.max(1, Math.round(power * (1 + r() * 3))) : 0;
        g.clearRect(0, 0, canvas.width, canvas.height);
        if (show > 0) {
          const layer = (dx, dy, col, alpha) => {
            g.fillStyle = rgb(col, alpha);
            for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++)
              if (lit(x - dx - shift[y], y - dy, b) && (show >= 1 || r() < show)) g.fillRect(x * CELL, y * CELL, CELL, CELL);
          };
          if (split) { layer(-split, 0, hot, .85); layer(split, power > .5 ? 1 : 0, cold, .7); }
          layer(0, 0, ink, split ? .92 : .95);
          const blocks = power ? Math.floor(power * 6 * r()) : 0;
          for (let i = 0; i < blocks; i++) {
            const bx = Math.floor(r() * COLS), by = Math.floor(r() * ROWS), bw = 2 + Math.floor(r() * 8), bh = 1 + Math.floor(r() * 3);
            for (let y = by; y < Math.min(ROWS, by + bh); y++) for (let x = bx; x < Math.min(COLS, bx + bw); x++)
              if (r() < .55) { g.fillStyle = rgb([hot, cold, ink][Math.floor(r() * 3)], .5 + r() * .5); g.fillRect(x * CELL, y * CELL, CELL, CELL); }
          }
        }
        g.globalCompositeOperation = "destination-out";
        g.fillStyle = "rgba(0,0,0,.28)";
        for (let y = 1; y < canvas.height; y += 2) g.fillRect(0, y, canvas.width, 1);
        g.globalCompositeOperation = "source-over";
        if (!still) requestAnimationFrame(draw);
      };
      requestAnimationFrame(draw);
    };
    art.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(src);
  }

  const save = async (changes) => {
    const r = await postJson("/settings", changes);
    const got = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(got.error || r.status);
    return got;
  };
  document.querySelectorAll("input[data-pref]").forEach((c) => c.addEventListener("change", async () => {
    try { await save({[c.dataset.pref]: c.checked}); } catch (err) { c.checked = !c.checked; }
  }));
  document.querySelectorAll("input[data-engine]").forEach((c) => c.addEventListener("change", async () => {
    try { await save({engine: c.dataset.engine, on: c.checked}); } catch (err) { c.checked = !c.checked; }
  }));
  const form = document.querySelector(".model-form");
  if (form) {
    const addr = form.querySelector("#addr"), pick = form.querySelector("#model"), state = form.querySelector(".state");
    const say = (text, ok) => { state.textContent = text; state.className = "state " + (ok ? "ok" : "bad"); };
    const load = async () => {
      say("asking…", true);
      try {
        const got = await (await fetch("/settings/models?address=" + encodeURIComponent(addr.value))).json();
        if (got.error) return say(got.error, false);
        const now = pick.value || pick.dataset.now;
        pick.innerHTML = "";
        for (const m of got.models) { const o = document.createElement("option"); o.value = o.textContent = m; pick.append(o); }
        if (got.models.includes(now)) pick.value = now;
        say(`${got.models.length} model${got.models.length === 1 ? "" : "s"} on ${addr.value}`, true);
      } catch (err) { say("could not ask", false); }
    };
    form.querySelector(".test").addEventListener("click", load);
    form.querySelector(".save").addEventListener("click", async () => {
      try { const got = await save({ollama: addr.value, model: pick.value}); say(`saved: ${got.model} on ${got.ollama.replace("http://", "")}`, true); }
      catch (err) { say(String(err.message || err), false); }
    });
    if (addr.value) load();
  }

  document.querySelectorAll(".paper .abstract").forEach((p) => p.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!String(window.getSelection()).trim()) p.classList.toggle("open");
  }));

  document.querySelectorAll(".hit").forEach((h) => {
    const go = h.querySelector("h3 a");
    if (!go) return;
    const away = (e) => e.target.closest("a, button, input, kbd");
    let down = null;
    h.addEventListener("mousedown", (e) => { down = [e.clientX, e.clientY]; });
    h.addEventListener("click", (e) => {
      const moved = down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4;
      if (away(e) || moved || e.detail > 1) return;
      const target = safeHttpUrl(go.href);
      if (!target) return;
      if (e.ctrlKey || e.metaKey || e.shiftKey) window.open(target, "_blank", "noopener");
      else location.href = target;
    });
    h.addEventListener("auxclick", (e) => {
      if (e.button !== 1 || away(e)) return;
      e.preventDefault();
      const target = safeHttpUrl(go.href);
      if (target) window.open(target, "_blank", "noopener");
    });
  });

  const hits = [...document.querySelectorAll(".hit")];
  let at = -1;
  document.addEventListener("keydown", (e) => {
    if (e.target.matches("input, textarea, select") || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "/") { e.preventDefault(); box && (box.focus(), box.select()); return; }
    if (e.key === "Escape" && reading) { closeRead(); return; }
    if (e.key === "a" && ai) { askAI(); return; }
    if (/^[1-9]$/.test(e.key) && hits[+e.key - 1]) { const a = hits[+e.key - 1].querySelector("h3 a"); const u = a && safeHttpUrl(a.href); if (u) location.href = u; return; }
    if (e.key === "r" && hits[at]) { const t = hits[at].querySelector("a.tool[data-read]"); if (t) read(t.dataset.read); return; }
    if (e.key === "b" && hits[at]) { hits[at].querySelector('.rank button[data-act=block]')?.click(); return; }
    if (!hits.length || !["j", "k", "Enter", "o"].includes(e.key)) return;
    if (e.key === "Enter" || e.key === "o") { const a = hits[at]?.querySelector("h3 a"); const u = a && safeHttpUrl(a.href); if (u) location.href = u; return; }
    hits[at]?.classList.remove("focus");
    at = Math.max(0, Math.min(hits.length - 1, at + (e.key === "j" ? 1 : -1)));
    hits[at].classList.add("focus");
    hits[at].scrollIntoView({block: "nearest"});
  });
});
