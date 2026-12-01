"""search.bresilla.com: web search through searx, drawn in the sites' own style.

searx (bresilla/searx) runs on loopback and answers in SearXNG's JSON; this page asks it,
draws the results, and signs image and favicon addresses for searx's own proxies, so the
browser only ever talks to this site. The login proxy in front puts the name in a header.
"""

import hashlib
import hmac
import html
import http.client
import json
import os
import threading
import traceback
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as Late
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlencode, urlparse

import site_ui

env = os.environ.get
LISTEN = env("SEARCH_LISTEN", "127.0.0.1:8096")
ENGINE = env("SEARCH_ENGINE", "127.0.0.1:8095")
DOMAIN = env("SEARCH_DOMAIN", "search.bresilla.com")
SECRET = Path(env("SEARCH_SECRET", "/var/lib/search/secret"))
SOURCE = "https://github.com/bresilla/searx"
SITE = "search"
CATEGORIES = [("general", "Web", "search"), ("images", "Images", "image"), ("videos", "Videos", "play"),
              ("news", "News", "news"), ("it", "IT", "code"), ("science", "Science", "book"),
              ("music", "Music", "music")]
KNOWN = {key for key, _, _ in CATEGORIES}
TIMES = [("", "Any time"), ("day", "Past day"), ("week", "Past week"), ("month", "Past month"), ("year", "Past year")]
LINKS = [("search", "/", "Search"), ("sites", "/sites", "Sites"), ("engines", "/engines", "Engines")]
# Each user's raised, lowered and blocked sites, one JSON file per login name.
SITES = SECRET.parent / "sites"
VERDICTS = {"raise", "lower", "block"}
SITES_LOCK = threading.Lock()
# The image and video strips are asked for beside the web search, and dropped if late.
POOL = ThreadPoolExecutor(max_workers=16)
STRIP_WAIT = 2.5

STYLE = site_ui.STYLE + """
.home { min-height: 52vh; display: grid; place-content: center; gap: var(--s5); text-align: center; }
.home .mark { display: flex; gap: var(--s3); align-items: center; justify-content: center; font-size: 34px; color: var(--accent-ink); }
.home .mark svg { width: 40px; height: 40px; }
.home form.q { width: min(640px, 92vw); }
form.q { display: flex; gap: var(--s2); margin: 0; position: relative; }
form.q input[type=search] { flex: 1; margin: 0; height: 42px; font-size: 16px; padding: 0 var(--s4);
  border-radius: var(--site-radius); border: 1px solid var(--line-strong); background: var(--raised); color: var(--fg); min-width: 0; }
form.q input[type=search]:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent); }
form.q button { height: 42px; padding: 0 var(--s5); border-radius: var(--site-radius); display: inline-flex; align-items: center; gap: var(--s2); }
form.q button svg { width: 18px; height: 18px; }
.suggest { position: absolute; top: 46px; left: 0; right: 0; z-index: 5; list-style: none; margin: 0; padding: var(--s1) 0;
  background: var(--raised); border: 1px solid var(--line-strong); border-radius: var(--site-radius-large); text-align: left; }
.suggest:empty { display: none; }
.suggest li { padding: var(--s1) var(--s4); cursor: pointer; }
.suggest li.on, .suggest li:hover { background: var(--hover); }
.hint { color: var(--mute); font-size: var(--site-font-tiny); }
.layout { display: grid; grid-template-columns: minmax(0, 760px) minmax(0, 340px); gap: var(--s7); align-items: start; }
.results { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0; }
.hit { display: grid; grid-template-columns: 36px minmax(0, 1fr); column-gap: var(--s4); row-gap: 2px; min-width: 0; position: relative;
  padding: var(--s5) var(--s4); margin: 0 calc(var(--s4) * -1);
  border-radius: var(--site-radius);
  transition: background-color .22s ease, transform .22s cubic-bezier(.2, .7, .2, 1);
  animation: rise .42s cubic-bezier(.2, .7, .2, 1) both; animation-delay: calc(var(--i, 0) * 32ms); }
.hit + .hit::after { content: ""; position: absolute; top: 0; left: var(--s4); right: var(--s4);
  border-top: 1px dashed color-mix(in srgb, var(--accent) 45%, transparent); transition: opacity .22s ease; }
.hit::before { content: ""; position: absolute; left: 0; top: var(--s3); bottom: var(--s3); width: 2px; border-radius: 2px;
  background: var(--accent); transform: scaleY(0); transform-origin: center; transition: transform .26s cubic-bezier(.2, .7, .2, 1); }
.hit:hover, .hit.focus { background: color-mix(in srgb, var(--accent) 6%, transparent); transform: translateX(3px); }
.hit:hover::before, .hit.focus::before { transform: scaleY(1); }
.hit:hover::after, .hit.focus::after, .hit:hover + .hit::after, .hit.focus + .hit::after { opacity: 0; }
@keyframes rise { from { opacity: 0; transform: translateY(8px); } }
.hit > * { grid-column: 2; }
.hit .where { display: flex; gap: var(--s2); align-items: center; font-size: var(--site-font-tiny); color: var(--mute); min-width: 0; }
.hit .where img { position: absolute; left: var(--s4); top: calc(var(--s5) + 2px); width: 36px; height: 36px; padding: 6px;
  box-sizing: border-box; border-radius: 10px; background: var(--panel); border: 1px solid var(--line); flex: none;
  transition: transform .3s cubic-bezier(.3, 1.6, .5, 1); }
.hit:hover .where img { transform: scale(1.18) rotate(-6deg); }
.hit .where span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hit h3 { margin: 0; font-size: 19px; font-weight: normal; line-height: 1.3; }
.hit h3 a { text-decoration: none; background: linear-gradient(currentColor, currentColor) 0 100% / 0 1px no-repeat;
  transition: background-size .32s cubic-bezier(.2, .7, .2, 1); padding-bottom: 1px; }
.hit:hover h3 a, .hit.focus h3 a { background-size: 100% 1px; }
.hit h3 a:visited { color: color-mix(in srgb, var(--accent-ink) 65%, var(--mute)); }
.hit p { margin: 2px 0 0; color: var(--fg); opacity: .86; overflow-wrap: anywhere; }
.hit .meta { display: flex; gap: var(--s2); flex-wrap: wrap; font-size: var(--site-font-tiny); color: var(--mute); margin-top: 2px; }
.hit .meta .eng { border: 1px solid var(--line); border-radius: var(--site-radius-small); padding: 0 8px; opacity: .55; transition: opacity .2s ease, border-color .2s ease; }
.hit:hover .meta .eng, .hit.focus .meta .eng { opacity: 1; border-color: var(--line-strong); }
.hit.media { grid-template-columns: 200px minmax(0, 1fr); gap: var(--s4); align-items: start; }
.hit.media > * { grid-column: auto; }
.hit.media .where img { position: static; width: 16px; height: 16px; padding: 0; border: 0; border-radius: 3px; background: none; }
.hit.media .thumb { width: 200px; aspect-ratio: 16 / 9; object-fit: cover; border-radius: var(--site-radius-large); background: var(--panel);
  transition: transform .35s cubic-bezier(.2, .7, .2, 1), box-shadow .35s ease; }
.hit.media:hover .thumb { transform: scale(1.03); box-shadow: 0 6px 18px -10px color-mix(in srgb, var(--accent) 60%, transparent); }
/* Images in justified rows: each keeps its shape, the row fills the width; the title shows on hover. */
.images { display: flex; flex-wrap: wrap; gap: 10px; }
.images::after { content: ""; flex-grow: 999; }
.images a { position: relative; flex: var(--ar, 1.5) 1 calc(var(--ar, 1.5) * 240px); height: 240px; min-width: 120px; max-width: 100%;
  display: block; text-decoration: none; color: #fff; font-size: var(--site-font-tiny);
  animation: rise .42s cubic-bezier(.2, .7, .2, 1) both; animation-delay: calc(var(--i, 0) * 18ms); }
.images .frame { display: block; height: 100%; overflow: hidden; border-radius: var(--site-radius-large); background: var(--panel);
  transition: box-shadow .25s ease; }
.images .frame::after { content: ""; position: absolute; inset: 0; border-radius: inherit; opacity: 0; transition: opacity .2s ease;
  background: linear-gradient(transparent 55%, rgb(0 0 0 / .72)); }
.images img { width: 100%; height: 100%; object-fit: cover; display: block; transition: transform .5s cubic-bezier(.2, .7, .2, 1); }
.images a > span:not(.frame) { position: absolute; left: 0; right: 0; padding: 0 12px; opacity: 0; pointer-events: none;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-shadow: 0 1px 3px rgb(0 0 0 / .6);
  transform: translateY(4px); transition: opacity .2s ease, transform .25s ease; }
.images a > span:nth-child(2) { bottom: 26px; font-size: var(--site-font-small); }
.images a > span:nth-child(3) { bottom: 8px; }
.images a:hover .frame, .images a.on .frame { box-shadow: 0 0 0 2px var(--accent); }
.images a:hover .frame::after, .images a.on .frame::after { opacity: 1; }
.images a:hover img { transform: scale(1.03); }
.images a:hover > span:not(.frame) { opacity: 1; transform: none; }
.images a:hover > span:nth-child(3) { opacity: .8; }
.videos { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: var(--s6) var(--s5); }
.vid { display: grid; gap: 4px; align-content: start; text-decoration: none; color: var(--fg); min-width: 0;
  animation: rise .42s cubic-bezier(.2, .7, .2, 1) both; animation-delay: calc(var(--i, 0) * 22ms); }
.vid .frame { position: relative; aspect-ratio: 16 / 9; overflow: hidden; border-radius: var(--site-radius-large);
  border: 1px solid transparent; background: var(--panel); margin-bottom: 4px;
  transition: border-color .25s ease, transform .3s cubic-bezier(.2, .7, .2, 1), box-shadow .3s ease; }
.vid .frame img { width: 100%; height: 100%; object-fit: cover; display: block; transition: transform .5s cubic-bezier(.2, .7, .2, 1); }
.vid .len { position: absolute; right: 6px; bottom: 6px; padding: 1px 6px; border-radius: var(--site-radius-small);
  font-size: var(--site-font-tiny); color: #fff; background: rgb(0 0 0 / .72); }
.vid .play { position: absolute; inset: 0; display: grid; place-items: center; opacity: 0; transition: opacity .25s ease;
  background: linear-gradient(transparent, rgb(0 0 0 / .25)); }
.vid .play svg { width: 42px; height: 42px; color: #fff; filter: drop-shadow(0 2px 6px rgb(0 0 0 / .5));
  transform: scale(.8); transition: transform .3s cubic-bezier(.3, 1.6, .5, 1); }
.vid:hover .frame { border-color: var(--accent); transform: translateY(-3px);
  box-shadow: 0 10px 22px -14px color-mix(in srgb, var(--accent) 70%, transparent); }
.vid:hover .frame img { transform: scale(1.05); }
.vid:hover .play { opacity: 1; } .vid:hover .play svg { transform: scale(1); }
.vid .vt { font-size: 15px; line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; transition: color .2s ease; }
.vid:hover .vt { color: var(--accent-ink); }
.vid .vm, .vid .vs { font-size: var(--site-font-tiny); color: var(--mute); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vid .vs { opacity: .7; }
.answer { border: 1px solid var(--line-strong); border-radius: var(--site-radius-large); padding: var(--s4) var(--s5);
  background: var(--panel); font-size: 17px; }
.did { color: var(--mute); }
.pages { display: flex; gap: var(--s3); align-items: center; margin-top: var(--s6); }
.slow { color: var(--mute); font-size: var(--site-font-tiny); margin-top: var(--s5); }
.layout.wide { grid-template-columns: minmax(0, 1fr); }
form.q input[type=search] { transition: border-color .2s ease, box-shadow .25s ease, background-color .2s ease; }
form.q button { transition: transform .2s cubic-bezier(.3, 1.6, .5, 1), filter .2s ease; }
form.q button:hover { filter: brightness(1.08); }
form.q button:active { transform: translateY(1px); }
form.q button svg { transition: transform .3s cubic-bezier(.3, 1.6, .5, 1); }
form.q button:hover svg { transform: rotate(-12deg) scale(1.1); }
.suggest:not(:empty) { animation: drop .18s ease-out both; transform-origin: top; }
.suggest li { transition: background-color .12s ease, padding-left .18s ease; }
.suggest li.on, .suggest li:hover { padding-left: calc(var(--s4) + 4px); }
@keyframes drop { from { opacity: 0; transform: translateY(-4px) scaleY(.96); } }
.answer, .did { animation: rise .4s cubic-bezier(.2, .7, .2, 1) both; }
.answer { margin-bottom: var(--s3); }
aside > * { animation: rise .5s cubic-bezier(.2, .7, .2, 1) both; }
aside > :nth-child(2) { animation-delay: .08s; } aside > :nth-child(3) { animation-delay: .16s; } aside > :nth-child(4) { animation-delay: .24s; }

/* The search sits in the band under the header, as the other sites' page heads do. */
.qband { padding-top: var(--s5); }
.qband form.q { max-width: none; }
.qband form.q input[type=search] { background: var(--page); }
.filters { display: flex; gap: var(--s1); align-items: center; flex-wrap: wrap; font-size: var(--site-font-small);
  color: var(--mute); margin: 0 0 var(--s4); }
.filters a { color: var(--mute); text-decoration: none; padding: 2px 10px; border-radius: var(--site-radius-small); border: 1px solid transparent;
  transition: color .18s ease, background-color .18s ease, border-color .18s ease; }
.filters a:hover { color: var(--fg); background: var(--hover); }
.filters a.on { color: var(--accent-ink); border-color: var(--line-strong); background: color-mix(in srgb, var(--accent) 10%, transparent); }
.filters .count { margin-left: auto; font-size: var(--site-font-tiny); }

/* The side panel: cards in the sites' style, each with a small titled head. */
aside { display: grid; gap: var(--s4); }
.sbox, .infobox { border: 1px solid var(--line); border-radius: var(--site-radius-large); background: var(--raised); overflow: hidden; }
.sbox h4 { margin: 0; padding: var(--s3) var(--s4); display: flex; gap: var(--s2); align-items: center;
  font-size: var(--site-font-small); font-weight: normal; letter-spacing: .04em; text-transform: uppercase; color: var(--mute);
  background: var(--panel); border-bottom: 1px dashed var(--line); }
.sbox h4 svg { width: 14px; height: 14px; color: var(--accent-ink); }
.infobox .pic { background: var(--panel); border-bottom: 1px dashed var(--line); display: grid; place-items: center; overflow: hidden; }
.infobox .pic img { max-width: 100%; max-height: 210px; object-fit: contain; display: block; transition: transform .6s cubic-bezier(.2, .7, .2, 1); }
.infobox:hover .pic img { transform: scale(1.03); }
.infobox .body { padding: var(--s4); display: grid; gap: var(--s3); }
.infobox .top { display: flex; gap: var(--s2); align-items: baseline; justify-content: space-between; flex-wrap: wrap; }
.infobox h3 { margin: 0; font-size: 20px; font-weight: normal; color: var(--accent-ink); }
.infobox .source { font-size: var(--site-font-tiny); color: var(--mute); border: 1px solid var(--line); border-radius: var(--site-radius-small); padding: 0 8px; }
.infobox .about { margin: 0; font-size: var(--site-font-small); line-height: 1.6; cursor: pointer;
  display: -webkit-box; -webkit-line-clamp: 5; -webkit-box-orient: vertical; overflow: hidden; }
.infobox .about.open { -webkit-line-clamp: unset; cursor: auto; }
.infobox dl { display: grid; grid-template-columns: minmax(80px, 38%) 1fr; margin: 0; font-size: var(--site-font-small); }
.infobox dt, .infobox dd { padding: 6px 0; border-top: 1px dashed var(--line); }
.infobox dt { color: var(--mute); padding-right: var(--s3); }
.infobox dd { margin: 0; overflow-wrap: anywhere; }
.infobox .links { display: flex; gap: var(--s2); flex-wrap: wrap; }
.infobox .links a, .bangs a { font-size: var(--site-font-tiny); text-decoration: none; padding: 3px 10px; border-radius: var(--site-radius-small);
  border: 1px solid var(--line-strong); color: var(--accent-ink); transition: background-color .18s ease, border-color .18s ease, transform .18s ease; }
.infobox .links a:hover, .bangs a:hover { background: color-mix(in srgb, var(--accent) 12%, transparent); border-color: var(--accent); transform: translateY(-1px); }
.related { display: grid; padding: var(--s1) 0; }
.related a { display: flex; gap: var(--s2); align-items: center; padding: 6px var(--s4); text-decoration: none;
  font-size: var(--site-font-small); transition: background-color .18s ease, padding-left .2s cubic-bezier(.2, .7, .2, 1); }
.related a svg { width: 13px; height: 13px; flex: none; color: var(--mute); transition: color .18s ease, transform .25s cubic-bezier(.3, 1.6, .5, 1); }
.related a:hover { background: var(--hover); padding-left: calc(var(--s4) + 4px); }
.related a:hover svg { color: var(--accent-ink); transform: rotate(-12deg) scale(1.1); }
.bangs { display: flex; gap: var(--s2); flex-wrap: wrap; padding: var(--s3) var(--s4); }
.src { display: grid; grid-template-columns: minmax(0, 7.5em) 1fr 2em; gap: var(--s2); align-items: center;
  padding: 4px var(--s4); font-size: var(--site-font-tiny); color: var(--mute); }
.src:first-of-type { padding-top: var(--s3); } .src:last-child { padding-bottom: var(--s3); }
.src span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.src i { height: 6px; border-radius: 999px; background: var(--line); position: relative; overflow: hidden; }
.src i::after { content: ""; position: absolute; inset: 0; width: calc(var(--w) * 100%); border-radius: inherit;
  background: var(--accent); transform-origin: left; animation: grow .7s cubic-bezier(.2, .7, .2, 1) both .3s; }
.src b { font-weight: normal; text-align: right; color: var(--fg); }
@keyframes grow { from { transform: scaleX(0); } }

.pages a { text-decoration: none; padding: 2px 10px; border-radius: var(--site-radius-small); border: 1px dashed var(--line-strong);
  transition: background-color .2s ease, border-color .2s ease; }
.pages a:hover { background: var(--hover); border-style: solid; border-color: var(--accent); }
.home .mark svg { animation: float 5s ease-in-out infinite; }
@keyframes float { 50% { transform: translateY(-4px) rotate(-3deg); } }
/* A thin bar runs along the top while the next page of results is on its way. */
body.busy::before { content: ""; position: fixed; top: 0; left: 0; height: 2px; width: 40%; z-index: 50;
  background: linear-gradient(90deg, transparent, var(--accent), transparent); animation: sweep 1s ease-in-out infinite; }
@keyframes sweep { from { transform: translateX(-100%); } to { transform: translateX(260%); } }
/* Images and videos for the same words, between the web results. */
.strip { margin: var(--s3) 0 var(--s5); min-width: 0; overflow: hidden; animation: rise .45s cubic-bezier(.2, .7, .2, 1) both; }
.strip h4 { display: flex; justify-content: space-between; align-items: center; margin: 0 0 var(--s2); font-weight: normal;
  color: var(--mute); font-size: var(--site-font-small); }
.strip h4 a { font-size: var(--site-font-tiny); }
.strip .row { display: flex; gap: 8px; height: 130px; overflow: hidden; }
.strip .row a { flex: 0 0 calc(var(--ar, 1.5) * 130px); border-radius: var(--site-radius); overflow: hidden; background: var(--panel);
  transition: box-shadow .2s ease; }
.strip .row a:hover { box-shadow: 0 0 0 2px var(--accent); }
.strip .row img { width: 100%; height: 100%; object-fit: cover; display: block; }
.strip .videos { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--s4); }
.strip .vid .vt { font-size: var(--site-font-small); }

/* Raise, lower or block a site: on the result, when hovered. */
.rank { position: absolute; right: var(--s4); bottom: var(--s4); display: flex; gap: 4px; opacity: 0; transition: opacity .2s ease; }
.hit:hover .rank, .hit.focus .rank, .rank:focus-within { opacity: 1; }
.rank button { height: 26px; padding: 0 8px; font: inherit; font-size: var(--site-font-tiny); border-radius: var(--site-radius-small);
  background: var(--panel); color: var(--fg); border: 1px solid var(--line); cursor: pointer; transition: border-color .15s ease, color .15s ease; }
.rank button:hover { border-color: var(--accent); color: var(--accent-ink); }
.rank button.on { border-color: var(--accent); color: var(--accent-ink); background: color-mix(in srgb, var(--accent) 12%, transparent); }
.rank button[data-act=block]:hover { border-color: #d55; color: #e66; }
.hit .pin { font-size: var(--site-font-tiny); color: var(--accent-ink); border: 1px solid color-mix(in srgb, var(--accent) 50%, transparent);
  border-radius: var(--site-radius-small); padding: 0 6px; margin-left: 8px; vertical-align: middle; }
.hit.lowered { opacity: .62; }
.hit.gone { opacity: .35; pointer-events: none; }
.hidden-note { color: var(--mute); font-size: var(--site-font-tiny); margin-top: var(--s4); }

/* An image opens beside the grid instead of leaving the page. */
body.peek .layout.wide { margin-right: min(520px, 42vw); }
body.peek .images a { height: 150px; flex-basis: calc(var(--ar, 1.5) * 150px); }
.preview { position: fixed; top: 0; right: 0; bottom: 0; width: min(520px, 42vw); z-index: 30; overflow-y: auto;
  background: var(--raised); border-left: 1px solid var(--line-strong); box-shadow: -20px 0 40px -24px rgb(0 0 0 / .6);
  padding: var(--s6); display: grid; align-content: start; gap: var(--s4); animation: slide .25s cubic-bezier(.2, .7, .2, 1) both; }
@keyframes slide { from { transform: translateX(24px); opacity: 0; } }
.preview .big { width: 100%; max-height: 60vh; object-fit: contain; border-radius: var(--site-radius-large); background: var(--panel); }
.preview h3 { margin: 0; font-weight: normal; font-size: 17px; }
.preview .facts { color: var(--mute); font-size: var(--site-font-small); display: flex; gap: var(--s3); flex-wrap: wrap; }
.preview .acts { display: flex; gap: var(--s2); flex-wrap: wrap; }
.preview .acts a { padding: 6px 12px; border-radius: var(--site-radius); border: 1px solid var(--line-strong); text-decoration: none; }
.preview .acts a.go { background: var(--accent); color: var(--page); border-color: var(--accent); }
.preview .close { position: absolute; top: var(--s3); right: var(--s3); width: 32px; height: 32px; border-radius: var(--site-radius);
  border: 1px solid var(--line); background: var(--panel); color: var(--fg); cursor: pointer; font: inherit; }
.preview .more { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
.preview .more img { width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: var(--site-radius); cursor: pointer; display: block; }

/* The sites page: what is raised, lowered or blocked. */
.site-list { display: grid; gap: var(--s2); }
.site-row { display: flex; gap: var(--s3); align-items: center; padding: var(--s2) var(--s4); border: 1px solid var(--line);
  border-radius: var(--site-radius); background: var(--raised); }
.site-row img { width: 18px; height: 18px; border-radius: 4px; }
.site-row b { font-weight: normal; flex: 1; }
.site-row button { font: inherit; font-size: var(--site-font-tiny); padding: 2px 10px; border-radius: var(--site-radius-small);
  border: 1px solid var(--line-strong); background: var(--panel); color: var(--fg); cursor: pointer; }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation: none !important; transition: none !important; }
}
@media (max-width: 980px) { .layout { grid-template-columns: minmax(0, 1fr); } body.peek .layout.wide { margin-right: 0; }
  .preview { width: 100%; top: auto; height: 70vh; border-left: 0; border-top: 1px solid var(--line-strong); } }
@media (max-width: 560px) { .hit.media { grid-template-columns: minmax(0, 1fr); } .hit.media .thumb { width: 100%; } form.q button span { display: none; }
  .images a { height: 150px; flex-basis: calc(var(--ar, 1.5) * 150px); } .strip .videos { grid-template-columns: minmax(0, 1fr); }
  .rank { position: static; opacity: 1; grid-column: 2; margin-top: var(--s1); } }
"""

SCRIPT = site_ui.SCRIPT + """
document.addEventListener("DOMContentLoaded", () => {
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
  // The infobox's text opens in full on a click.
  document.querySelectorAll(".infobox .about").forEach((p) => p.addEventListener("click", () => p.classList.add("open")));
  // The bar along the top while the next results load.
  const busy = () => document.body.classList.add("busy");
  document.querySelectorAll("form.q").forEach((f) => f.addEventListener("submit", busy));
  document.querySelectorAll('.tabs a, .filters a, .pages a, .related a, .did a').forEach((a) => a.addEventListener("click", busy));
  window.addEventListener("pageshow", () => document.body.classList.remove("busy"));
  // A picture that fails takes its tile or its slot with it.
  document.querySelectorAll(".images img, .hit img, .vid img").forEach((img) => img.addEventListener("error", () => {
    if (img.closest(".images")) img.closest("a").remove(); else img.remove();
  }));
  // Each picture's own shape sets its share of the row.
  document.querySelectorAll(".images a, .strip .row a").forEach((a) => {
    const img = a.querySelector("img");
    const fit = () => { if (img.naturalWidth && img.naturalHeight)
      a.style.setProperty("--ar", Math.max(.4, Math.min(img.naturalWidth / img.naturalHeight, 3)).toFixed(3)); };
    if (img.complete) fit(); else img.addEventListener("load", fit);
  });

  // Raise, lower or block a result's site; the same button again takes it back.
  const tell = async (site, act) => {
    const r = await fetch("/sites", {method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({site, act})});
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

  // An image opens in a panel beside the grid; Esc closes it, the arrows move along.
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
    panel.querySelector(".go").href = a.href;
    panel.querySelector(".raw").href = a.dataset.raw;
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

  const hits = [...document.querySelectorAll(".hit")];
  let at = -1;
  document.addEventListener("keydown", (e) => {
    if (e.target.matches("input, textarea, select")) return;
    if (e.key === "/") { e.preventDefault(); box && (box.focus(), box.select()); return; }
    if (!hits.length || !["j", "k", "Enter", "o"].includes(e.key)) return;
    if (e.key === "Enter" || e.key === "o") { const a = hits[at]?.querySelector("h3 a"); if (a) location.href = a.href; return; }
    hits[at]?.classList.remove("focus");
    at = Math.max(0, Math.min(hits.length - 1, at + (e.key === "j" ? 1 : -1)));
    hits[at].classList.add("focus");
    hits[at].scrollIntoView({block: "nearest"});
  });
});
"""


def text(value):
    """Engine text arrives with HTML entities in it; decoded once, then escaped for the page."""
    return html.escape(html.unescape(str(value)))


def secret():
    return SECRET.read_text().strip()


def signed(path, url):
    """An address for searx's own proxy, which fetches `url` from hive instead of the browser."""
    if not url or url.startswith("data:"):
        return url
    if url.startswith("//"):
        url = "https:" + url
    sig = hmac.new(secret().encode(), url.encode(), hashlib.sha256).hexdigest()
    return f"{path}?url={quote(url, safe='')}&h={sig}"


def favicon(url):
    parts = urlparse(url)
    if parts.scheme not in ("http", "https") or not parts.netloc:
        return ""
    return signed("/favicon_proxy", f"{parts.scheme}://{parts.netloc}")


def site_of(url):
    """The site a result is from: its host without a leading www."""
    host = (urlparse(url).hostname or "").lower()
    return host.removeprefix("www.")


def sites_file(name):
    safe = "".join(c for c in (name or "") if c.isalnum() or c in "._-")[:64]
    return SITES / f"{safe}.json" if safe else None


def sites_of(name):
    """{site: raise|lower|block} for this user; nobody signed in has none."""
    path = sites_file(name)
    try:
        data = json.loads(path.read_text()) if path and path.exists() else {}
    except (OSError, ValueError):
        return {}
    return {k: v for k, v in data.items() if isinstance(k, str) and v in VERDICTS}


def set_site(name, site, act):
    path = sites_file(name)
    if not path:
        return None
    with SITES_LOCK:
        sites = sites_of(name)
        if act in VERDICTS:
            sites[site] = act
        else:
            sites.pop(site, None)
        SITES.mkdir(mode=0o700, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(sites, indent=1, sort_keys=True))
        tmp.replace(path)
    return sites


def verdict(url, sites):
    """The user's word on a result's site, a parent domain counting for its subdomains."""
    host = site_of(url)
    while host:
        if host in sites:
            return sites[host]
        host = host.partition(".")[2] if "." in host.partition(".")[2] else ""
    return None


def rerank(results, sites):
    """Raised sites first, lowered last, blocked gone; otherwise searx's order. Also how many were blocked."""
    if not sites:
        return results, 0
    up, mid, down, gone = [], [], [], 0
    for r in results:
        v = verdict(r.get("url") or "", sites)
        if v == "block":
            gone += 1
            continue
        r["_verdict"] = v
        (up if v == "raise" else down if v == "lower" else mid).append(r)
    return up + mid + down, gone


def ask(path, params):
    """searx's answer: (status, JSON or None, a redirect or None)."""
    conn = http.client.HTTPConnection(*ENGINE.rsplit(":", 1), timeout=20)
    try:
        conn.request("GET", f"{path}?{urlencode(params)}", headers={"Accept": "application/json"})
        res = conn.getresponse()
        body = res.read()
        if res.status in (301, 302, 303, 307, 308):
            return res.status, None, res.getheader("Location")
        try:
            return res.status, json.loads(body or b"null"), None
        except ValueError:
            return res.status, None, None
    finally:
        conn.close()


def page(title, body, name, here, *, active="search"):
    out = site_ui.page(site=SITE, title=title, body=body, links=LINKS, active=active, name=name, here=here,
                       style=STYLE, script=SCRIPT)
    # The browser offers to add the site as a search engine from this link.
    return out.replace("</title>", '</title><link rel=search type="application/opensearchdescription+xml" '
                       'title=search href="/opensearch.xml"><link rel=icon href="/favicon.svg">', 1)


def box(q="", category="general", autofocus=False):
    e = html.escape
    keep = f'<input type=hidden name=c value="{e(category)}">' if category != "general" else ""
    return (f'<form class=q action=/search method=get role=search>'
            f'<input type=search name=q value="{e(q)}" placeholder="Search the web" autocomplete=off '
            f'spellcheck=false aria-label=Search{" autofocus" if autofocus else ""}>{keep}'
            f'<ul class=suggest></ul><button type=submit>{site_ui.icon("search")}<span>Search</span></button></form>')


def home(name):
    body = (f'<div class=home><div class=mark>{site_ui.logo()}<span>search</span></div>{box(autofocus=True)}'
            f'<div class=hint><kbd>/</kbd> to search · <kbd>j</kbd> <kbd>k</kbd> to move through results · '
            f'<code>!w</code> <code>!gh</code> <code>!yt</code> to pick an engine · <code>!!g</code> to go straight there</div></div>')
    return page("search", body, name, "/")


def link(q, **over):
    params = {"q": q, **{k: v for k, v in over.items() if v not in ("", None, 1, "general")}}
    return "/search?" + urlencode(params)


def controls(url, said):
    site = site_of(url)
    if not site:
        return ""
    buttons = "".join(f'<button type=button data-act={act} class="{"on" if said == act else ""}" title="{tip} {html.escape(site)}">{label}</button>'
                      for act, label, tip in (("raise", "▲ raise", "Show first:"), ("lower", "▼ lower", "Show last:"),
                                              ("block", "⊘ block", "Never show:")))
    return f'<div class=rank data-site="{html.escape(site)}">{buttons}</div>'


def hit(r, i=0, signed_in=False):
    e = html.escape
    url = r.get("url") or ""
    parts = urlparse(url)
    where = e(parts.netloc + (parts.path if parts.path != "/" else ""))
    icon = favicon(url)
    said = r.get("_verdict")
    pin = '<span class=pin>★ raised</span>' if said == "raise" else ""
    head = (f'<div class=where>{f"<img src=\"{e(icon)}\" alt=\"\" loading=lazy>" if icon else ""}<span>{where}</span></div>'
            f'<h3><a href="{e(url)}" rel="noreferrer noopener">{text(r.get("title") or url)}</a>{pin}</h3>')
    content = r.get("content") or ""
    meta = []
    if r.get("publishedDate"):
        stamp = str(r["publishedDate"])
        meta.append(f"<span>{e(stamp[:10] if stamp[:4].isdigit() and stamp[4:5] == '-' else stamp)}</span>")
    if r.get("author"):
        meta.append(f"<span>{text(r['author'])}</span>")
    meta += [f'<span class=eng>{e(x)}</span>' for x in (r.get("engines") or [r.get("engine")]) if x]
    inner = f'{head}{f"<p>{text(content)}</p>" if content else ""}<div class=meta>{"".join(meta)}</div>'
    rank = controls(url, said) if signed_in else ""
    kind = " lowered" if said == "lower" else ""
    thumb = r.get("thumbnail") or (r.get("img_src") if "video" in (r.get("template") or "") else "")
    if thumb:
        return (f'<div class="hit media{kind}" style="--i:{min(i, 14)}"><img class=thumb src="{e(signed("/image_proxy", thumb))}" alt="" loading=lazy>'
                f'<div>{inner}</div>{rank}</div>')
    return f'<div class="hit{kind}" style="--i:{min(i, 14)}">{inner}{rank}</div>'


def extras(r):
    """Engine extras (length, views, published...), sent as "key: value | key: value"."""
    raw = r.get("metadata") or ""
    if isinstance(raw, dict):
        return {str(k): str(v) for k, v in raw.items()}
    pairs = (part.split(":", 1) for part in str(raw).split(" | ") if ":" in part)
    return {k.strip(): v.strip() for k, v in pairs}


def video(r, i=0):
    """A video as a tile: the picture with its length on it, the title, then who and when."""
    e = html.escape
    url = r.get("url") or ""
    more = extras(r)
    thumb = r.get("thumbnail") or r.get("img_src") or ""
    pic = f'<img src="{e(signed("/image_proxy", thumb))}" alt="" loading=lazy>' if thumb else ""
    length = more.get("length", "")
    length = length[1:] if len(length) > 4 and length[0] == "0" and length[1].isdigit() else length
    badge = f'<span class=len>{e(length)}</span>' if length else ""
    stamp = str(r.get("publishedDate") or "")
    when = more.get("published") or (stamp[:10] if stamp[:4].isdigit() else stamp)
    facts = [x for x in (r.get("author"), more.get("views"), when) if x]
    return (f'<a class=vid href="{e(url)}" rel="noreferrer noopener" style="--i:{min(i, 30)}">'
            f'<span class=frame>{pic}{badge}<span class=play>{site_ui.icon("play")}</span></span>'
            f'<span class=vt>{text(r.get("title") or url)}</span>'
            f'<span class=vm>{" · ".join(text(x) for x in facts)}</span>'
            f'<span class=vs>{e(urlparse(url).netloc.removeprefix("www."))}</span></a>')


def shape(r):
    """Width over height from searx's "1920 x 1080", or nothing; the page measures the picture otherwise."""
    w, _, h = str(r.get("resolution") or "").lower().replace(" ", "").partition("x")
    try:
        ratio = int(w) / int(h)
    except (ValueError, ZeroDivisionError):
        return ""
    return f"--ar:{max(.4, min(ratio, 3)):.3f};"


def image(r, i=0):
    e = html.escape
    src = r.get("thumbnail") or r.get("thumbnail_src") or r.get("img_src") or ""
    full = r.get("img_src") or src
    page_url = r.get("url") or full
    facts = " · ".join(str(x) for x in (r.get("resolution"), r.get("img_format")) if x)
    return (f'<a href="{e(page_url)}" title="{text(r.get("title") or "")}" rel="noreferrer noopener" style="--i:{min(i, 30)};{shape(r)}"'
            f' data-full="{e(signed("/image_proxy", full))}" data-raw="{e(full)}" data-facts="{e(facts)}">'
            f'<span class=frame><img src="{e(signed("/image_proxy", src))}" alt="" loading=lazy></span><span>{text(r.get("title") or "")}</span>'
            f'<span>{e(site_of(page_url))}</span></a>')


def strip_images(q, results):
    e = html.escape
    tiles = "".join(f'<a href="{e(r.get("url") or r.get("img_src") or "")}" rel="noreferrer noopener" style="{shape(r)}" '
                    f'title="{text(r.get("title") or "")}"><img src="{e(signed("/image_proxy", r.get("thumbnail") or r.get("thumbnail_src") or r.get("img_src") or ""))}" alt="" loading=lazy></a>'
                    for r in results[:8] if r.get("thumbnail") or r.get("thumbnail_src") or r.get("img_src"))
    if not tiles:
        return ""
    return (f'<div class=strip><h4><span>Images</span><a href="{e(link(q, c="images"))}">all images →</a></h4>'
            f'<div class=row>{tiles}</div></div>')


def strip_videos(q, results):
    tiles = "".join(video(r, i) for i, r in enumerate(results[:3]))
    if not tiles:
        return ""
    return (f'<div class=strip><h4><span>Videos</span><a href="{html.escape(link(q, c="videos"))}">all videos →</a></h4>'
            f'<div class=videos>{tiles}</div></div>')


def answer(a):
    e = html.escape
    if isinstance(a, dict):
        said = a.get("answer") or a.get("content") or ""
        url = a.get("url")
        return f'<div class=answer>{text(said)}{f" <a href=\"{e(url)}\">source</a>" if url else ""}</div>'
    return f'<div class=answer>{text(a)}</div>'


def infobox(b):
    e = html.escape
    img = f'<img src="{e(signed("/image_proxy", b["img_src"]))}" alt="">' if b.get("img_src") else ""
    # SearXNG sends attributes as [{label, value}]; searx as {label: value}.
    raw = b.get("attributes") or []
    pairs = raw.items() if isinstance(raw, dict) else [(a.get("label", ""), a.get("value", "")) for a in raw if isinstance(a, dict)]
    attrs = "".join(f'<dt>{text(k)}</dt><dd>{text(v)}</dd>' for k, v in list(pairs)[:12] if v)
    urls = "".join(f'<a href="{e(u.get("url", ""))}" rel="noreferrer noopener">{e(u.get("title", ""))}</a>'
                   for u in (b.get("urls") or [])[:6] if u.get("url"))
    about = f'<p class=about title="Show all">{text(b["content"])}</p>' if b.get("content") else ""
    source = f'<span class=source>{e(str(b.get("engine") or "").replace("_", " "))}</span>' if b.get("engine") else ""
    return (f'<div class=infobox>{f"<div class=pic>{img}</div>" if img else ""}<div class=body>'
            f'<div class=top><h3>{text(b.get("infobox") or b.get("title") or "")}</h3>{source}</div>{about}'
            f'{f"<dl>{attrs}</dl>" if attrs else ""}{f"<div class=links>{urls}</div>" if urls else ""}</div></div>')


def side_box(title, ico, body):
    return f'<section class=sbox><h4>{site_ui.icon(ico)}<span>{html.escape(title)}</span></h4>{body}</section>'


ELSEWHERE = [("Wikipedia", "https://en.wikipedia.org/wiki/Special:Search?search="),
             ("GitHub", "https://github.com/search?q="), ("YouTube", "https://www.youtube.com/results?search_query="),
             ("Reddit", "https://www.reddit.com/search/?q="), ("Maps", "https://www.openstreetmap.org/search?query="),
             ("Google", "https://www.google.com/search?q=")]


def elsewhere(q):
    e = html.escape
    return side_box("Search elsewhere", "globe", '<div class=bangs>' + "".join(
        f'<a href="{e(url + quote(q))}" rel="noreferrer noopener">{e(label)}</a>' for label, url in ELSEWHERE) + "</div>")


def sources(results):
    """How many results each engine gave, as short bars."""
    e = html.escape
    count = {}
    for r in results:
        for x in r.get("engines") or [r.get("engine")]:
            if x:
                count[x] = count.get(x, 0) + 1
    if not count:
        return ""
    top = max(count.values())
    rows = "".join(f'<div class=src><span>{e(name)}</span><i style="--w:{n / top:.2f}"></i><b>{n}</b></div>'
                   for name, n in sorted(count.items(), key=lambda kv: -kv[1])[:8])
    return side_box("Sources", "server", rows)


def results_page(name, query):
    e = html.escape
    q = (query.get("q") or [""])[0].strip()
    category = (query.get("c") or ["general"])[0]
    category = category if category in KNOWN else "general"
    when = (query.get("t") or [""])[0]
    when = when if when in {k for k, _ in TIMES} else ""
    try:
        pageno = max(1, min(int((query.get("p") or ["1"])[0]), 20))
    except ValueError:
        pageno = 1
    if not q:
        return 302, "/"
    params = {"q": q, "format": "json", "categories": category, "pageno": pageno}
    if when:
        params["time_range"] = when
    # The first web page also shows images and videos for the same words, asked at the same time.
    extra = {}
    if category == "general" and pageno == 1 and not q.startswith("!"):
        for kind in ("images", "videos"):
            extra[kind] = POOL.submit(ask, "/search", {**params, "categories": kind})
    status, data, redirect = ask("/search", params)
    if redirect:
        for f in extra.values():
            f.cancel()
        return 302, redirect
    strips = {}
    for kind, f in extra.items():
        try:
            _, got, _ = f.result(timeout=STRIP_WAIT)
        except (Late, OSError):
            continue
        if isinstance(got, dict):
            strips[kind] = got.get("results") or []
    sites = sites_of(name)
    signed_in = bool(sites_file(name))
    here = link(q, c=category, t=when, p=pageno)
    tabs = site_ui.tabs([(link(q, c=key, t=when), label, ico, None, None, key == category) for key, label, ico in CATEGORIES])
    times = "".join(f'<a href="{e(link(q, c=category, t=key))}" class="{"on" if key == when else ""}">{e(label)}</a>'
                    for key, label in TIMES)
    band = f'<div class="band qband">{box(q, category)}{tabs}</div>'
    if not isinstance(data, dict):
        body = (f'{band}'
                f'<div class=empty>searx did not answer ({status}). Try again in a moment.</div>')
        return 200, page(q, body, name, here)
    results, hidden = rerank(data.get("results") or [], sites)
    found = data.get("number_of_results") or 0
    summary = f'{len(results)} results' + (f' of about {found:,}' if found and found > len(results) else "")
    main = "".join(answer(a) for a in data.get("answers") or [])
    corrections = [c for c in data.get("corrections") or [] if isinstance(c, str)]
    if corrections:
        main += '<div class=did>Did you mean ' + ", ".join(
            f'<a href="{e(link(c, c=category, t=when))}">{e(c)}</a>' for c in corrections[:3]) + "?</div>"
    if category == "images":
        main += f'<div class=images>{"".join(image(r, i) for i, r in enumerate(results))}</div>'
    elif category == "videos":
        main += f'<div class=videos>{"".join(video(r, i) for i, r in enumerate(results))}</div>'
    else:
        pictures = strip_images(q, rerank(strips.get("images") or [], sites)[0])
        clips = strip_videos(q, rerank(strips.get("videos") or [], sites)[0])
        for i, r in enumerate(results):
            main += hit(r, i, signed_in)
            if i == 1:
                main, pictures = main + pictures, ""
            elif i == 3:
                main, clips = main + clips, ""
        main += pictures + clips
    if not results and not data.get("answers"):
        main += f'<div class=empty>Nothing found for <b>{e(q)}</b>.</div>'
    if hidden:
        main += f'<div class=hidden-note>{hidden} result{"s" if hidden > 1 else ""} from blocked sites left out · <a href="/sites">sites</a></div>'
    nav = ""
    if pageno > 1:
        nav += f'<a href="{e(link(q, c=category, t=when, p=pageno - 1))}">← Previous</a>'
    if results:
        nav += f'<span class=mute>page {pageno}</span><a href="{e(link(q, c=category, t=when, p=pageno + 1))}">Next →</a>'
    slow = data.get("unresponsive_engines") or []
    slow_note = ("<div class=slow>No answer from " + ", ".join(e(str(s[0] if isinstance(s, list) else s)) for s in slow)
                 + "</div>") if slow else ""
    side = "".join(infobox(b) for b in (data.get("infoboxes") or [])[:2])
    related = [s for s in data.get("suggestions") or [] if isinstance(s, str)]
    if related:
        side += side_box("Related searches", "search", '<div class=related>' + "".join(
            f'<a href="{e(link(s, c=category))}">{site_ui.icon("search")}<span>{e(s)}</span></a>' for s in related[:8]) + "</div>")
    if category not in ("images", "videos"):
        side += elsewhere(q) + sources(results)
    body = (f'{band}<div class=filters>{times}<span class=count>{e(summary)}</span></div>'
            f'<div class="layout{" wide" if category in ("images", "videos") else ""}"><div><div class=results>{main}</div><div class=pages>{nav}</div>{slow_note}</div>'
            f'<aside>{side}</aside></div>')
    return 200, page(q, body, name, here)


def engines_page(name):
    e = html.escape
    status, data, _ = ask("/config", {})
    engines = (data or {}).get("engines") or []
    rows = sorted(((x.get("name", ""), ", ".join(x.get("categories") or []), "on" if x.get("enabled") else "off")
                   for x in engines if isinstance(x, dict)), key=lambda r: (r[2] != "on", r[0]))
    on = sum(1 for r in rows if r[2] == "on")
    body = (site_ui.band("Engines", "search", summary=f"{on} of {len(rows)} enabled · "
                         f'<a href="{SOURCE}">searx source</a> (AGPL-3.0)')
            + site_ui.section("Engines", site_ui.table(["Engine", "Categories", "State"],
                                                       [[e(a), e(b), site_ui.pill("ok" if c == "on" else "none", c)] for a, b, c in rows])))
    return page("engines", body, name, "/engines", active="engines")


def sites_page(name):
    e = html.escape
    if not sites_file(name):
        body = site_ui.band("Sites", "globe") + '<div class=empty>Sign in to raise, lower or block sites.</div>'
        return page("sites", body, name, "/sites", active="sites")
    sites = sites_of(name)
    groups = []
    for act, title in (("raise", "Raised: shown first"), ("lower", "Lowered: shown last"), ("block", "Blocked: never shown")):
        rows = "".join(f'<div class=site-row data-site="{e(s)}"><img src="{e(favicon("https://" + s))}" alt="" loading=lazy>'
                       f'<b>{e(s)}</b><button type=button data-act=clear>remove</button></div>'
                       for s in sorted(k for k, v in sites.items() if v == act))
        groups.append(site_ui.section(title, f'<div class=site-list>{rows}</div>' if rows else '<div class=mute>None yet.</div>'))
    body = (site_ui.band("Sites", "globe", summary=f"{len(sites)} sites · hover a result and use ▲ ▼ ⊘ to add one")
            + "".join(groups))
    return page("sites", body, name, "/sites", active="sites")


def opensearch():
    base = f"https://{DOMAIN}"
    return f"""<?xml version="1.0" encoding="utf-8"?>
<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/" xmlns:moz="http://www.mozilla.org/2006/browser/search/">
  <ShortName>search</ShortName>
  <Description>search.bresilla.com</Description>
  <InputEncoding>UTF-8</InputEncoding>
  <Image type="image/svg+xml">{base}/favicon.svg</Image>
  <Url type="text/html" method="get" template="{base}/search?q={{searchTerms}}"/>
  <Url type="application/x-suggestions+json" method="get" template="{base}/ac?q={{searchTerms}}"/>
  <moz:SearchForm>{base}/</moz:SearchForm>
</OpenSearchDescription>"""


class Handler(BaseHTTPRequestHandler):
    server_version = "search"

    def reply(self, code, body, kind="text/html; charset=utf-8", headers=()):
        data = body.encode() if isinstance(body, str) else body
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        for k, v in headers:
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        try:
            self.route()
        except Exception as error:
            traceback.print_exception(error)
            self.reply(500, page("error", '<div class=empty>Something went wrong drawing this page.</div>', None, "/"))

    def do_POST(self):
        try:
            self.change_site()
        except Exception as error:
            traceback.print_exception(error)
            self.reply(500, json.dumps({"error": "failed"}), "application/json")

    def change_site(self):
        """POST /sites {site, act}: only from this site's own pages, for the signed-in user."""
        name = self.headers.get("X-Forwarded-Preferred-Username")
        same = self.headers.get("Sec-Fetch-Site") == "same-origin" or self.headers.get("Origin") == f"https://{DOMAIN}"
        if urlparse(self.path).path != "/sites" or not same or not sites_file(name):
            return self.reply(403, json.dumps({"error": "not allowed"}), "application/json")
        try:
            size = min(int(self.headers.get("Content-Length") or 0), 4096)
            body = json.loads(self.rfile.read(size) or b"{}")
            site, act = str(body.get("site", "")).lower().strip(), str(body.get("act", ""))
        except (ValueError, AttributeError):
            return self.reply(400, json.dumps({"error": "bad request"}), "application/json")
        if not site or len(site) > 253 or not all(c.isalnum() or c in ".-" for c in site) or act not in VERDICTS | {"clear"}:
            return self.reply(400, json.dumps({"error": "bad request"}), "application/json")
        sites = set_site(name, site, act)
        self.reply(200, json.dumps({"site": site, "act": sites.get(site)}), "application/json")

    def route(self):
        url = urlparse(self.path)
        query = parse_qs(url.query)
        name = self.headers.get("X-Forwarded-Preferred-Username")
        if url.path == "/":
            if query.get("q"):
                return self.reply(302, "", headers=[("Location", "/search?" + url.query)])
            return self.reply(200, home(name))
        if url.path == "/search":
            code, out = results_page(name, query)
            if code == 302:
                return self.reply(302, "", headers=[("Location", out)])
            return self.reply(code, out)
        if url.path == "/ac":
            q = (query.get("q") or [""])[0]
            _, data, _ = ask("/autocompleter", {"q": q}) if len(q) >= 2 else (200, None, None)
            # searx answers either a flat list or OpenSearch's [query, [suggestions]].
            items = data if isinstance(data, list) else []
            if len(items) == 2 and isinstance(items[1], list):
                items = items[1]
            return self.reply(200, json.dumps([q, [s for s in items if isinstance(s, str) and s.strip().lower() != q.strip().lower()]]),
                              "application/x-suggestions+json")
        if url.path == "/engines":
            return self.reply(200, engines_page(name))
        if url.path == "/sites":
            return self.reply(200, sites_page(name))
        if url.path == "/opensearch.xml":
            return self.reply(200, opensearch(), "application/opensearchdescription+xml")
        if url.path == "/favicon.svg":
            return self.reply(200, site_ui.logo(), "image/svg+xml")
        if url.path == "/healthz":
            return self.reply(200, "ok", "text/plain")
        self.reply(404, page("not found", '<div class=empty>Nothing here.</div>', name, url.path))

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    host, port = LISTEN.rsplit(":", 1)
    ThreadingHTTPServer((host, int(port)), Handler).serve_forever()
