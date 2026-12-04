"""search.bresilla.com: web search through searx, drawn in the sites' own style.

searx (bresilla/searx) runs on loopback and answers in SearXNG's JSON; this page asks it,
draws the results, and signs image and favicon addresses for searx's own proxies, so the
browser only ever talks to this site. The login proxy in front puts the name in a header.
"""

import ast
import colorsys
import datetime
import hashlib
import hmac
import html
import http.client
import ipaddress
import json
import math
import operator
import os
import re
import socket
import ssl
import threading
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as Late
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlencode, urljoin, urlparse

try:
    import zoneinfo
except ImportError:
    zoneinfo = None

import site_ui

env = os.environ.get
LISTEN = env("SEARCH_LISTEN", "127.0.0.1:8096")
ENGINE = env("SEARCH_ENGINE", "127.0.0.1:8095")
DOMAIN = env("SEARCH_DOMAIN", "search.bresilla.com")
SECRET = Path(env("SEARCH_SECRET", "/var/lib/search/secret"))
SOURCE = "https://github.com/bresilla/searx"
SITE = "search"
CATEGORIES = [("general", "Web", "search"), ("images", "Images", "image"), ("videos", "Videos", "play"),
              ("forums", "Forums", "user"), ("models", "3D", "box"), ("science", "Papers", "book")]
# Tabs made of chosen sites, each searched on its own at the same time and merged.
SITE_TABS = {
    # Forums: what people say rather than what sites sell.
    "forums": ["reddit.com", "news.ycombinator.com", "lobste.rs", "lemmy.world", "stackexchange.com",
               "stackoverflow.com", "discourse.nixos.org"],
    # 3D: models to buy, download or print.
    "models": ["sketchfab.com", "turbosquid.com", "cgtrader.com", "printables.com", "thingiverse.com",
               "polyhaven.com", "free3d.com", "cults3d.com", "blendswap.com", "makerworld.com"],
}
# Bangs for my own places, taken before searx sees the query.
BANGS = {
    "git": "https://git.bresilla.com/explore/repos?q={}",
    "work": "https://work.bresilla.com/search?q={}",
    "nix": "https://search.nixos.org/packages?channel=unstable&query={}",
    "nixo": "https://search.nixos.org/options?channel=unstable&query={}",
    "hm": "https://home-manager-options.extranix.com/?release=master&query={}",
    "dot": "https://github.com/search?type=code&q=repo%3Abresilla%2Fnixos+{}",
}
# My own things searched beside the web: gitea's public repositories and work's projects and tasks.
GITEA = env("SEARCH_GITEA", "")
GITEA_HOST = env("SEARCH_GITEA_HOST", "git.bresilla.com")
WORK = env("SEARCH_WORK", "")
WORK_TOKEN = SECRET.parent / "work-token"
CA = env("SEARCH_CA", "")
# The quick answer: a model on Ollama, reached over NetBird.
OLLAMA = env("SEARCH_OLLAMA", "")
MODEL = env("SEARCH_MODEL", "qwen3:8b")
HISTORY = SECRET.parent / "history"
KNOWN = {key for key, _, _ in CATEGORIES}
TIMES = [("", "Any time"), ("day", "Past day"), ("week", "Past week"), ("month", "Past month"), ("year", "Past year")]
LINKS = [("search", "/", "Search"), ("sites", "/sites", "Sites"), ("settings", "/settings", "Settings"), ("engines", "/engines", "Engines")]
# Each user's raised, lowered and blocked sites, one JSON file per login name.
SITES = SECRET.parent / "sites"
VERDICTS = {"raise", "lower", "block"}
SITES_LOCK = threading.Lock()
# The image and video strips are asked for beside the web search, and dropped if late.
POOL = ThreadPoolExecutor(max_workers=16)
STRIP_WAIT = 2.5

STYLE = site_ui.STYLE + """
.home { min-height: 52vh; display: grid; grid-template-columns: minmax(0, 1fr); place-content: center; justify-items: center; gap: var(--s5); text-align: center; }
.home .mark.big { width: min(240px, 100%); }
.home .mark.big svg, .home .mark.big canvas { width: 100%; height: auto; animation: none; }
.home .mark.big canvas { image-rendering: pixelated; }
.home .hint { max-width: min(720px, 100%); line-height: 2; }
.home .mark { display: flex; gap: var(--s3); align-items: center; justify-content: center; font-size: 34px; color: var(--accent-ink); }
.home .mark svg { width: 40px; height: 40px; }
.home form.q { width: min(640px, 100%); }
form.q { display: flex; gap: var(--s2); margin: 0; position: relative; }
form.q input[type=search] { flex: 1; margin: 0; height: 42px; font-size: 16px; padding: 0 var(--s4);
  border-radius: var(--site-radius); border: 1px solid var(--line-strong); background: var(--field); color: var(--fg); min-width: 0; }
form.q input[type=search]:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent); }
form.q button { height: 42px; padding: 0 var(--s5); border-radius: var(--site-radius); display: inline-flex; align-items: center; gap: var(--s2); }
form.q button svg { width: 18px; height: 18px; }
.suggest { position: absolute; top: calc(100% + 4px); left: 0; right: 0; z-index: 5; list-style: none; margin: 0; padding: var(--s1) 0;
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
.hit { cursor: pointer; }
@media (max-width: 640px) { .hit { margin-inline: 0; padding-inline: var(--s2); } }
.hit .rank button, .hit .meta .tool { cursor: pointer; }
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
form.q button:hover, .field button.save:hover, .preview .acts a.go:hover { background: var(--accent-hover); color: var(--on-accent); filter: none; }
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
.qband form.q { flex: 1; min-width: 0; }
.qband form.q :is(input[type=search], button) { height: var(--site-nav-height); font-size: var(--site-font-size); }
.qband form.q input[type=search] { min-width: 0; background: var(--page); }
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
.preview .acts a.go { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
.preview .close { position: absolute; top: var(--s3); right: var(--s3); width: 32px; height: 32px; border-radius: var(--site-radius);
  border: 1px solid var(--line); background: var(--panel); color: var(--fg); cursor: pointer; font: inherit; }
.preview .more { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
.preview .more img { width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: var(--site-radius); cursor: pointer; display: block; }

/* Worked-out answers, the quick answer and my own things, above the results. */
.answer.calc, .answer.clock { font-size: 20px; }
.answer .swatch { display: inline-block; width: 22px; height: 22px; border-radius: 6px; vertical-align: -5px; margin-right: 10px;
  border: 1px solid var(--line-strong); }
.answer code { overflow-wrap: anywhere; }
.ai { border: 1px solid var(--line-strong); border-radius: var(--site-radius-large); padding: var(--s3) var(--s4); margin-bottom: var(--s4);
  background: linear-gradient(135deg, color-mix(in srgb, var(--accent) 9%, var(--raised)), var(--raised)); }
.ai .ask { font: inherit; background: none; border: 0; color: var(--accent-ink); cursor: pointer; padding: 0; display: inline-flex; gap: 8px; align-items: center; }
.ai .ask kbd { font-size: var(--site-font-tiny); }
.ai.on .ask { pointer-events: none; color: var(--mute); }
.ai.on.busy .ask::after { content: "writing…"; color: var(--mute); }
.ai .said { white-space: pre-wrap; line-height: 1.6; margin-top: var(--s2); }
.ai .said:empty { display: none; }
.ai .said a { text-decoration: none; font-size: var(--site-font-tiny); vertical-align: super; padding: 0 2px; color: var(--accent-ink); }
.ai .cites { margin: var(--s2) 0 0; padding-left: 1.6em; font-size: var(--site-font-tiny); color: var(--mute); }
.ai .cites:empty { display: none; }
.ai .cites a { color: var(--mute); }
.yours { border: 1px solid var(--line); border-radius: var(--site-radius-large); margin-bottom: var(--s4); overflow: hidden; background: var(--raised); }
.yours h4 { margin: 0; padding: var(--s2) var(--s4); display: flex; gap: var(--s2); align-items: center; font-weight: normal;
  font-size: var(--site-font-small); color: var(--mute); background: var(--panel); border-bottom: 1px dashed var(--line); }
.yours h4 svg { width: 14px; height: 14px; color: var(--accent-ink); }
.yours a { display: grid; grid-template-columns: 22px minmax(0, max-content) minmax(0, 1fr); gap: var(--s3); align-items: center;
  padding: 6px var(--s4); text-decoration: none; transition: background-color .15s ease; }
.yours a:hover { background: var(--hover); }
.yours .k svg { width: 15px; height: 15px; color: var(--accent-ink); }
.yours .n { color: var(--mute); font-size: var(--site-font-tiny); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hit .sub { display: flex; flex-wrap: wrap; gap: 2px var(--s4); margin-top: 4px; font-size: var(--site-font-small); }
.hit .sub a { text-decoration: none; max-width: 32ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hit .sub a:hover { text-decoration: underline; }
.hit .meta .tool { color: var(--mute); text-decoration: none; opacity: 0; transition: opacity .2s ease, color .15s ease; }
.hit:hover .meta .tool, .hit.focus .meta .tool { opacity: 1; }
.hit .meta .tool:hover { color: var(--accent-ink); }

/* Papers: who, where and when, then the abstract, opened in full on a click. */
.hit.paper { grid-template-columns: minmax(0, 1fr); }
.hit.paper > * { grid-column: 1; }
.hit.paper .authors { color: var(--mute); font-size: var(--site-font-small); }
.hit.paper .meta .tool { opacity: 1; color: var(--accent-ink); }
.hit.paper .abstract { margin-top: var(--s2); font-size: var(--site-font-small); line-height: 1.65; cursor: text;
  display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; }
.hit.paper .abstract.open { -webkit-line-clamp: unset; }
.hit.paper .abstract.none { color: var(--mute); }

/* 3D tiles without a picture show their site's icon. */
.vid.model .noimg { position: absolute; inset: 0; display: grid; place-items: center;
  background: linear-gradient(135deg, var(--panel), color-mix(in srgb, var(--accent) 12%, var(--panel))); }
.vid.model .noimg img { width: 48px; height: 48px; object-fit: contain; opacity: .85; }

/* The reader: a page's text, in the side panel or on its own page. */
.reader { line-height: 1.7; max-width: 70ch; }
.reader h2 { margin: var(--s1) 0 var(--s2); font-weight: normal; font-size: 20px; line-height: 1.35; }
.reader h3 { font-weight: normal; color: var(--accent-ink); margin: var(--s5) 0 var(--s2); }
.reader .where { color: var(--mute); font-size: var(--site-font-tiny); }
.reader .orig { font-size: var(--site-font-small); }
.reader pre { white-space: pre-wrap; background: var(--panel); padding: var(--s3); border-radius: var(--site-radius); overflow-x: auto; }
.reader blockquote { margin: 0; padding-left: var(--s4); border-left: 2px solid var(--accent); color: var(--mute); }
.reader li { margin-left: 1.2em; }
.readwrap { display: grid; justify-content: center; padding: var(--s6) 0; }
.preview.text { width: min(640px, 48vw); }

/* Recent searches on the home page, once remembering is on. */
.recent { display: flex; flex-wrap: wrap; gap: var(--s2); justify-content: center; align-items: center; max-width: min(640px, 100%);
  font-size: var(--site-font-small); }
.recent .chip { display: inline-flex; align-items: center; border: 1px solid var(--line); border-radius: 999px; background: var(--raised); }
.recent .chip a { padding: 2px 4px 2px 12px; text-decoration: none; }
.recent button { font: inherit; font-size: var(--site-font-tiny); color: var(--mute); background: none; border: 0; cursor: pointer; padding: 2px 8px; }
.recent button:hover { color: var(--accent-ink); }
.recent .hist-acts { display: inline-flex; }

/* The settings page: a switch per feature, and the model for the quick answer. */
.switches { display: grid; gap: var(--s2); }
.switch { display: grid; grid-template-columns: 42px minmax(0, 1fr); gap: var(--s4); align-items: center; padding: var(--s3) var(--s4);
  border: 1px solid var(--line); border-radius: var(--site-radius); background: var(--raised); cursor: pointer; position: relative; }
.switch input { position: absolute; opacity: 0; pointer-events: none; }
.switch .knob { width: 38px; height: 22px; border-radius: 999px; background: var(--line-strong); position: relative; transition: background-color .2s ease; }
.switch .knob::after { content: ""; position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%; background: var(--page);
  transition: transform .2s cubic-bezier(.3, 1.4, .5, 1); }
.switch input:checked + .knob { background: var(--accent); }
.switch input:checked + .knob::after { transform: translateX(16px); }
.switch input:focus-visible + .knob { box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 30%, transparent); }
.switch .what { display: grid; gap: 2px; }
.switch .what b { font-weight: normal; }
.switch .what span { color: var(--mute); font-size: var(--site-font-tiny); }
.switches.engines { grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); }
.switch:has(input:disabled) { cursor: default; opacity: .7; }
.model-form { display: grid; gap: var(--s3); max-width: 680px; }
.field { display: grid; grid-template-columns: 7em minmax(0, 1fr) auto; gap: var(--s3); align-items: center; }
.field input, .field select { height: 36px; padding: 0 var(--s3); font: inherit; color: var(--fg); background: var(--page);
  border: 1px solid var(--line-strong); border-radius: var(--site-radius); min-width: 0; }
.field button { height: 36px; padding: 0 var(--s4); font: inherit; border-radius: var(--site-radius); border: 1px solid var(--line-strong);
  background: var(--panel); color: var(--fg); cursor: pointer; }
.field button.save { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
.model-form .note { color: var(--mute); font-size: var(--site-font-small); }
.model-form .state.ok { color: var(--accent-ink); } .model-form .state.bad { color: #e66; }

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
  .rank { position: static; opacity: 1; grid-column: 2; flex-wrap: wrap; margin-top: var(--s1); } }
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

  // The quick answer: the model writes from the top results, citing them by number.
  const ai = document.querySelector(".ai");
  const askAI = () => {
    if (!ai || ai.classList.contains("on")) return;
    ai.classList.add("on", "busy");
    const said = ai.querySelector(".said"), cites = ai.querySelector(".cites");
    let text = "", urls = {};
    const draw = () => {
      said.textContent = "";
      for (const part of text.split(/(\\[\\d+\\])/)) {
        const n = part.match(/^\\[(\\d+)\\]$/);
        if (n && urls[n[1]]) {
          const a = document.createElement("a");
          a.href = urls[n[1]]; a.textContent = `[${n[1]}]`; a.rel = "noreferrer noopener";
          said.append(a);
        } else said.append(part);
      }
    };
    const es = new EventSource("/answer?q=" + encodeURIComponent(ai.dataset.q));
    es.addEventListener("sources", (m) => {
      for (const s of JSON.parse(m.data)) {
        urls[s.n] = s.url;
        const li = document.createElement("li"), a = document.createElement("a");
        a.href = s.url; a.textContent = s.title; a.rel = "noreferrer noopener";
        li.append(a); cites.append(li);
      }
    });
    es.addEventListener("text", (m) => { text += JSON.parse(m.data); draw(); });
    es.addEventListener("done", (m) => { const note = JSON.parse(m.data); if (note) { text += (text ? "\\n\\n" : "") + note; draw(); }
      ai.classList.remove("busy"); es.close(); });
    es.onerror = () => { ai.classList.remove("busy"); es.close(); };
  };
  ai?.querySelector(".ask").addEventListener("click", askAI);
  if (ai?.dataset.auto) askAI();

  // The reader: a result's text in the side panel, fetched by the server, not the browser.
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
        const o = line("a", "open the original →", "orig"); o.href = got.url; o.rel = "noreferrer noopener";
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

  // Recent searches: remember, forget, clear, stop.
  document.querySelectorAll("[data-hist]").forEach((b) => b.addEventListener("click", async () => {
    const r = await fetch("/history", {method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({act: b.dataset.hist, q: b.dataset.q || ""})});
    if (!r.ok) return;
    if (b.dataset.hist === "forget") b.closest(".chip").remove(); else location.reload();
  }));

  // The home logo as pixels: they rain in flickering in the accent, settle, hold, then scatter away.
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
      // The theme's colours: the ink, the accent, and the accent's opposite for the split ghost.
      const colour = (v) => { const s = document.createElement("i"); s.style.color = `var(${v})`; document.body.append(s);
        const m = getComputedStyle(s).color.match(/\\d+/g) || [200, 200, 200]; s.remove(); return m.slice(0, 3).map(Number); };
      const rgb = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
      // The same glitch for ~66ms at a time, so it steps like broken video instead of shimmering.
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
        // How broken it is: 1 while it decodes or collapses, a short burst now and then while it holds.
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
        // Torn bands: rows that slip sideways together.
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
          // Corrupt blocks: small rectangles of static over the head.
          const blocks = power ? Math.floor(power * 6 * r()) : 0;
          for (let i = 0; i < blocks; i++) {
            const bx = Math.floor(r() * COLS), by = Math.floor(r() * ROWS), bw = 2 + Math.floor(r() * 8), bh = 1 + Math.floor(r() * 3);
            for (let y = by; y < Math.min(ROWS, by + bh); y++) for (let x = bx; x < Math.min(COLS, bx + bw); x++)
              if (r() < .55) { g.fillStyle = rgb([hot, cold, ink][Math.floor(r() * 3)], .5 + r() * .5); g.fillRect(x * CELL, y * CELL, CELL, CELL); }
          }
        }
        // CRT scanlines: every other line of pixels thinned out.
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

  // Settings: switches save as they flip; the model list comes from the Ollama named.
  const save = async (changes) => {
    const r = await fetch("/settings", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(changes)});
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

  // An abstract opens in full on a click, and folds again on another.
  document.querySelectorAll(".paper .abstract").forEach((p) => p.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!String(window.getSelection()).trim()) p.classList.toggle("open");
  }));

  // The whole result opens its page; dragging to select text still only selects.
  document.querySelectorAll(".hit").forEach((h) => {
    const go = h.querySelector("h3 a");
    if (!go) return;
    const away = (e) => e.target.closest("a, button, input, kbd");
    let down = null;
    h.addEventListener("mousedown", (e) => { down = [e.clientX, e.clientY]; });
    h.addEventListener("click", (e) => {
      const moved = down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4;
      if (away(e) || moved || e.detail > 1) return;
      if (e.ctrlKey || e.metaKey || e.shiftKey) window.open(go.href, "_blank", "noopener");
      else location.href = go.href;
    });
    h.addEventListener("auxclick", (e) => {
      if (e.button !== 1 || away(e)) return;
      e.preventDefault();
      window.open(go.href, "_blank", "noopener");
    });
  });

  const hits = [...document.querySelectorAll(".hit")];
  let at = -1;
  document.addEventListener("keydown", (e) => {
    if (e.target.matches("input, textarea, select") || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "/") { e.preventDefault(); box && (box.focus(), box.select()); return; }
    if (e.key === "Escape" && reading) { closeRead(); return; }
    if (e.key === "a" && ai) { askAI(); return; }
    if (/^[1-9]$/.test(e.key) && hits[+e.key - 1]) { const a = hits[+e.key - 1].querySelector("h3 a"); if (a) location.href = a.href; return; }
    if (e.key === "r" && hits[at]) { const t = hits[at].querySelector("a.tool[data-read]"); if (t) read(t.dataset.read); return; }
    if (e.key === "b" && hits[at]) { hits[at].querySelector('.rank button[data-act=block]')?.click(); return; }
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


# Each user's switches and their quick answer's model; anything unset takes the default.
SETTINGS = SECRET.parent / "settings"
FEATURES = [
    ("answers", "Worked-out answers", "Arithmetic, units, time zones, colours and hashes above the results."),
    ("ai", "Quick answer", "The ✦ box: a model writes an answer from the top results, with citations."),
    ("ai_auto", "Ask automatically", "Start the quick answer by itself when the search ends with ?."),
    ("strips", "Images and videos in Web", "A strip of pictures and three videos between the web results."),
    ("yours", "Yours", "My gitea repositories and work's projects, tasks and plans above the results."),
    ("group", "Group by site", "Later results from the same site go under the first one as links."),
    ("tools", "Archived and read links", "The Wayback copy, and the page's text in the side panel."),
    ("rank", "Raise, lower, block", "The buttons on each result; the sites page keeps working either way."),
]
DEFAULTS = {**{key: True for key, _, _ in FEATURES}, "ollama": OLLAMA, "model": MODEL, "off": []}
ENGINES = {"at": 0, "list": []}


def engine_list():
    """searx's engines with their categories, asked again every ten minutes."""
    if time.time() - ENGINES["at"] > 600 or not ENGINES["list"]:
        _, data, _ = ask("/config", {})
        found = [x for x in (data or {}).get("engines") or [] if isinstance(x, dict) and x.get("name")] if isinstance(data, dict) else []
        if found:
            ENGINES["list"], ENGINES["at"] = found, time.time()
    return ENGINES["list"]


def tune(params, category, off):
    """The search for one category, leaving out the engines this user switched off."""
    out = {**params, "categories": category}
    if off:
        keep = [x["name"] for x in engine_list() if x.get("enabled") and category in (x.get("categories") or []) and x["name"] not in off]
        if keep:
            out["engines"] = ",".join(keep)
    return out


def settings_file(name):
    path = sites_file(name)
    return SETTINGS / path.name if path else None


def prefs_of(name):
    path = settings_file(name)
    try:
        saved = json.loads(path.read_text()) if path and path.exists() else {}
    except (OSError, ValueError):
        saved = {}
    out = dict(DEFAULTS)
    out.update({k: v for k, v in saved.items() if k in DEFAULTS and type(v) is type(DEFAULTS[k])})
    return out


def save_prefs(name, changes):
    path = settings_file(name)
    with SITES_LOCK:
        now = prefs_of(name)
        now.update(changes)
        SETTINGS.mkdir(mode=0o700, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps({k: v for k, v in now.items() if v != DEFAULTS[k]}, indent=1))
        tmp.replace(path)
    return now


NETBIRD = ipaddress.ip_network("100.64.0.0/10")


def ollama_address(raw):
    """http://host:port for an Ollama on one of my NetBird machines, or a reason it is not one."""
    raw = raw.strip()
    if not raw:
        return "", None
    url = raw if "://" in raw else f"http://{raw}"
    parts = urlparse(url)
    if parts.scheme != "http" or not parts.hostname or parts.path not in ("", "/"):
        return None, "use host:port, like lama.netbird:11434"
    try:
        port = parts.port or 11434
        ips = {a[4][0] for a in socket.getaddrinfo(parts.hostname, port, family=socket.AF_INET)}
    except (OSError, ValueError):
        return None, f"{parts.hostname} does not resolve here"
    if not ips or not all(ipaddress.ip_address(ip) in NETBIRD for ip in ips):
        return None, "only NetBird machines (100.64.0.0/10) are allowed"
    return f"http://{parts.hostname}:{port}", None


def ollama_models(address):
    parts = urlparse(address)
    conn = http.client.HTTPConnection(parts.hostname, parts.port, timeout=5)
    try:
        conn.request("GET", "/api/tags")
        res = conn.getresponse()
        data = json.loads(res.read() or b"{}") if res.status == 200 else {}
    finally:
        conn.close()
    return sorted(m.get("name", "") for m in data.get("models") or [] if m.get("name"))


def own_bang(q):
    """Where one of my own bangs sends the query, or None: `!nix ripgrep` and `ripgrep !nix` alike."""
    words = q.split()
    for i, w in enumerate(words):
        if w.startswith("!") and w[1:].lower() in BANGS:
            rest = " ".join(words[:i] + words[i + 1:])
            return BANGS[w[1:].lower()].format(quote(rest))
    return None


# Searches remembered per user, only once they turned it on.
def history_file(name):
    path = sites_file(name)
    return HISTORY / path.name if path else None


def history_of(name):
    path = history_file(name)
    try:
        data = json.loads(path.read_text()) if path and path.exists() else {}
    except (OSError, ValueError):
        data = {}
    items = [x for x in data.get("items") or [] if isinstance(x, str)]
    return {"on": data.get("on") is True, "items": items}


def change_history(name, act, q=""):
    path = history_file(name)
    if not path:
        return None
    with SITES_LOCK:
        h = history_of(name)
        if act == "on":
            h["on"] = True
        elif act == "off":
            h = {"on": False, "items": []}
        elif act == "clear":
            h["items"] = []
        elif act == "forget":
            h["items"] = [x for x in h["items"] if x != q]
        elif act == "add" and h["on"] and q:
            h["items"] = [q] + [x for x in h["items"] if x.lower() != q.lower()][:29]
        HISTORY.mkdir(mode=0o700, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(h, indent=1))
        tmp.replace(path)
    return h


# Answers worked out here: arithmetic, units, time zones, colours and hashes.
OPS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv,
       ast.FloorDiv: operator.floordiv, ast.Mod: operator.mod, ast.Pow: operator.pow, ast.USub: operator.neg, ast.UAdd: operator.pos}


def arithmetic(q):
    expr = q.strip().rstrip("=").replace("^", "**").replace("×", "*").replace("÷", "/").replace(",", "")
    if not re.fullmatch(r"[\d\s.+\-*/%()]+", expr) or not re.search(r"\d\s*(\*\*|[+\-*/%])\s*[\d(.]", expr):
        return None

    def ev(node):
        if isinstance(node, ast.Expression):
            return ev(node.body)
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
            return node.value
        if isinstance(node, ast.UnaryOp) and type(node.op) in OPS:
            return OPS[type(node.op)](ev(node.operand))
        if isinstance(node, ast.BinOp) and type(node.op) in OPS:
            left, right = ev(node.left), ev(node.right)
            if isinstance(node.op, ast.Pow) and (abs(right) > 1000 or abs(left) > 1e6):
                raise ValueError("too big")
            return OPS[type(node.op)](left, right)
        raise ValueError("not arithmetic")
    try:
        value = ev(ast.parse(expr, mode="eval"))
    except (ValueError, SyntaxError, ZeroDivisionError, OverflowError, TypeError):
        return None
    if isinstance(value, float):
        value = int(value) if value.is_integer() and abs(value) < 1e15 else float(f"{value:.12g}")
    return f"{expr.replace('**', '^')} = {value:,}" if isinstance(value, int) else f"{expr.replace('**', '^')} = {value}"


UNITS = {  # unit: (kind, factor to the base unit)
    "mm": ("len", .001), "cm": ("len", .01), "m": ("len", 1), "km": ("len", 1000), "in": ("len", .0254), "ft": ("len", .3048),
    "yd": ("len", .9144), "mi": ("len", 1609.344), "nmi": ("len", 1852),
    "mg": ("mass", .001), "g": ("mass", 1), "kg": ("mass", 1000), "t": ("mass", 1e6), "oz": ("mass", 28.349523125), "lb": ("mass", 453.59237),
    "ml": ("vol", .001), "l": ("vol", 1), "gal": ("vol", 3.785411784), "floz": ("vol", .0295735295625), "cup": ("vol", .2365882365),
    "kmh": ("speed", 1 / 3.6), "mph": ("speed", .44704), "ms": ("speed", 1), "kn": ("speed", .514444),
    "b": ("data", 1), "kb": ("data", 1e3), "mb": ("data", 1e6), "gb": ("data", 1e9), "tb": ("data", 1e12),
    "kib": ("data", 1024), "mib": ("data", 1024 ** 2), "gib": ("data", 1024 ** 3), "tib": ("data", 1024 ** 4),
    "c": ("temp", None), "f": ("temp", None), "k": ("temp", None),
}
ALIASES = {"meter": "m", "meters": "m", "metre": "m", "km/h": "kmh", "kph": "kmh", "m/s": "ms", "knots": "kn", "inch": "in", "inches": "in",
           "feet": "ft", "foot": "ft", "miles": "mi", "mile": "mi", "kilo": "kg", "kilos": "kg", "pounds": "lb", "lbs": "lb",
           "ounces": "oz", "liter": "l", "litre": "l", "liters": "l", "gallons": "gal", "°c": "c", "°f": "f", "celsius": "c",
           "fahrenheit": "f", "kelvin": "k", "grams": "g", "gram": "g"}


def units(q):
    m = re.fullmatch(r"\s*(-?[\d.,]+)\s*([a-zA-Z°/]+)\s+(?:to|in|as)\s+([a-zA-Z°/]+)\s*", q)
    if not m:
        return None
    try:
        amount = float(m[1].replace(",", ""))
    except ValueError:
        return None
    a, b = (ALIASES.get(x.lower(), x.lower()) for x in (m[2], m[3]))
    if a not in UNITS or b not in UNITS or UNITS[a][0] != UNITS[b][0]:
        return None
    if UNITS[a][0] == "temp":
        k = {"c": amount + 273.15, "f": (amount - 32) * 5 / 9 + 273.15, "k": amount}[a]
        out = {"c": k - 273.15, "f": (k - 273.15) * 9 / 5 + 32, "k": k}[b]
    else:
        out = amount * UNITS[a][1] / UNITS[b][1]
    return f"{m[1]} {m[2]} = {float(f'{out:.6g}'):,} {m[3]}"


def zone_for(place):
    if not zoneinfo:
        return None
    want = place.strip().lower().replace(" ", "_")
    for z in sorted(zoneinfo.available_timezones()):
        if z.lower() == want or z.lower().rsplit("/", 1)[-1] == want:
            return z
    return {"utc": "UTC", "gmt": "UTC", "cet": "Europe/Amsterdam", "est": "America/New_York", "pst": "America/Los_Angeles"}.get(want)


def clock(q):
    m = re.fullmatch(r"\s*(?:what\s+)?time\s+(?:is\s+it\s+)?in\s+(.+?)\??\s*", q, re.I)
    zone = zone_for(m[1]) if m else None
    if not zone:
        return None
    now = datetime.datetime.now(zoneinfo.ZoneInfo(zone))
    return f"{now:%H:%M} in {zone.replace('_', ' ')} · {now:%A %-d %B} · UTC{now:%z}"


def colour(q):
    m = re.fullmatch(r"\s*#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\s*", q)
    if not m or (not q.strip().startswith("#") and (len(m[1]) == 3 or m[1].isdigit())):
        return None
    h = m[1] if len(m[1]) == 6 else "".join(c * 2 for c in m[1])
    r, g, b = (int(h[i:i + 2], 16) for i in (0, 2, 4))
    hh, ll, ss = colorsys.rgb_to_hls(r / 255, g / 255, b / 255)
    return (f'<span class=swatch style="background:#{h}"></span>#{h.lower()} · rgb({r}, {g}, {b}) · '
            f'hsl({round(hh * 360)}, {round(ss * 100)}%, {round(ll * 100)}%)')


def digest(q):
    m = re.fullmatch(r"\s*(md5|sha1|sha256|sha512)\s+(.+)", q, re.S)
    if not m:
        return None
    return f"{m[1]}: <code>{hashlib.new(m[1], m[2].encode()).hexdigest()}</code>"


def local_answer(q):
    """One worked-out answer for the query, as HTML, or nothing."""
    for make, kind in ((arithmetic, "calc"), (units, "calc"), (clock, "clock"), (colour, "colour"), (digest, "hash")):
        said = make(q)
        if said:
            body = said if kind in ("colour", "hash") else html.escape(said)
            return f'<div class="answer {kind}">{body}</div>'
    return ""


# My own things: gitea's repositories and work's projects, tasks and plans.
def own_repos(q):
    if not GITEA:
        return []
    conn = http.client.HTTPConnection(*urlparse(GITEA).netloc.rsplit(":", 1), timeout=4)
    try:
        conn.request("GET", f"/api/v1/repos/search?{urlencode({'q': q, 'limit': 4, 'sort': 'updated'})}",
                     headers={"Host": GITEA_HOST, "Accept": "application/json"})
        res = conn.getresponse()
        data = json.loads(res.read() or b"{}") if res.status == 200 else {}
    finally:
        conn.close()
    return [{"title": r.get("full_name", ""), "url": f"https://{GITEA_HOST}/{r.get('full_name', '')}", "kind": "repo",
             "note": (r.get("description") or "")[:120]} for r in data.get("data") or [] if r.get("full_name")]


def own_work(q):
    if not WORK or not WORK_TOKEN.exists():
        return []
    ctx = ssl.create_default_context(cafile=CA or None)
    host = urlparse(WORK).hostname
    conn = http.client.HTTPSConnection(host, timeout=4, context=ctx)
    try:
        conn.request("GET", f"/api/search?{urlencode({'q': q})}",
                     headers={"Authorization": f"Bearer {WORK_TOKEN.read_text().strip()}", "X-Work-Machine": "search"})
        res = conn.getresponse()
        data = json.loads(res.read() or b"{}") if res.status == 200 else {}
    finally:
        conn.close()
    base = WORK.rstrip("/")
    out = [{"title": p["name"], "url": f"{base}/p/{quote(p['name'])}", "kind": "project", "note": p.get("description") or ""}
           for p in (data.get("projects") or [])[:3]]
    out += [{"title": t["title"], "url": f"{base}/p/{quote(t['project'])}/t/{t['number']}", "kind": "task",
             "note": f"{t['project']} #{t['number']} · {t.get('state', '')}"} for t in (data.get("tasks") or [])[:3]]
    out += [{"title": l["title"], "url": f"{base}/p/{quote(l['project'])}/plans/{l['number']}", "kind": "plan",
             "note": f"{l['project']} plan {l['number']}"} for l in (data.get("plans") or [])[:2]]
    return out


def yours(items):
    if not items:
        return ""
    e = html.escape
    icons = {"repo": "repo", "project": "folder", "task": "check", "plan": "paths"}
    rows = "".join(f'<a href="{e(x["url"])}"><span class=k>{site_ui.icon(icons.get(x["kind"], "pin"))}</span>'
                   f'<span class=t>{e(x["title"])}</span><span class=n>{e(x["note"])}</span></a>' for x in items[:8])
    return f'<div class=yours><h4>{site_ui.icon("user")}<span>Yours</span></h4>{rows}</div>'


def grouped(results):
    """A site's later results go under its first one, as up to three sub-links."""
    first, out = {}, []
    for r in results:
        site = site_of(r.get("url") or "")
        lead = first.get(site)
        if lead is not None and len(lead.setdefault("_more", [])) < 3:
            lead["_more"].append(r)
            continue
        if site:
            first.setdefault(site, r)
        out.append(r)
    return out


# The reader: a page's text, fetched by hive from the public web only.
class Reader(HTMLParser):
    SKIP = {"script", "style", "noscript", "nav", "footer", "header", "aside", "form", "svg", "button", "template",
            "table", "figure", "sup"}
    KEEP = {"p": "p", "h1": "h", "h2": "h", "h3": "h", "h4": "h", "li": "li", "pre": "pre", "blockquote": "q"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.title, self.blocks, self.skip, self.cur, self.tag, self.in_title, self.main = "", [], 0, [], None, False, 0
        self.main_blocks = []

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self.skip += 1
        elif tag == "title":
            self.in_title = True
        elif tag in ("article", "main"):
            self.main += 1
        elif tag in self.KEEP and not self.skip:
            self.flush()
            self.tag = self.KEEP[tag]
        elif tag == "br" and self.tag:
            self.cur.append("\n")

    def handle_endtag(self, tag):
        if tag in self.SKIP:
            self.skip = max(0, self.skip - 1)
        elif tag == "title":
            self.in_title = False
        elif tag in ("article", "main"):
            self.flush()
            self.main = max(0, self.main - 1)
        elif tag in self.KEEP:
            self.flush()

    def handle_data(self, data):
        if self.in_title:
            self.title += data
        elif self.tag and not self.skip:
            self.cur.append(data)

    def flush(self):
        text = "".join(self.cur)
        text = text if self.tag == "pre" else re.sub(r"\s+", " ", text).strip()
        if self.tag and len(text) > (1 if self.tag in ("h", "li", "pre") else 40):
            (self.main_blocks if self.main else self.blocks).append([self.tag, text[:4000]])
        self.cur, self.tag = [], None


def public_ip(host):
    addrs = {a[4][0] for a in socket.getaddrinfo(host, None, family=socket.AF_INET, type=socket.SOCK_STREAM)}
    good = [a for a in addrs if ipaddress.ip_address(a).is_global]
    if not good or len(good) != len(addrs):
        raise ValueError("not a public address")
    return good[0]


def fetch_public(url, hops=4):
    """(final url, HTML text); only http(s) on public addresses, checked at every redirect."""
    for _ in range(hops):
        parts = urlparse(url)
        if parts.scheme not in ("http", "https") or not parts.hostname:
            raise ValueError("not a web address")
        port = parts.port or (443 if parts.scheme == "https" else 80)
        ip = public_ip(parts.hostname)
        raw = socket.create_connection((ip, port), timeout=8)
        sock = ssl.create_default_context().wrap_socket(raw, server_hostname=parts.hostname) if parts.scheme == "https" else raw
        conn = http.client.HTTPConnection(parts.hostname, port, timeout=8)
        conn.sock = sock
        try:
            path = (parts.path or "/") + (f"?{parts.query}" if parts.query else "")
            conn.request("GET", path, headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) reader", "Accept": "text/html,text/plain",
                                               "Accept-Language": "en"})
            res = conn.getresponse()
            if res.status in (301, 302, 303, 307, 308) and res.getheader("Location"):
                url = urljoin(url, res.getheader("Location"))
                continue
            kind = res.getheader("Content-Type") or ""
            if res.status != 200 or not kind.startswith(("text/html", "text/plain", "application/xhtml")):
                raise ValueError(f"the page answered {res.status} {kind.split(';')[0]}")
            body = res.read(3 * 1024 * 1024)
            charset = re.search(r"charset=([\w-]+)", kind)
            return url, body.decode(charset[1] if charset else "utf-8", errors="replace"), kind
        finally:
            conn.close()
    raise ValueError("too many redirects")


def read_page(url):
    final, text, kind = fetch_public(url)
    if kind.startswith("text/plain"):
        return {"title": final, "site": site_of(final), "url": final, "blocks": [["pre", text[:20000]]]}
    p = Reader()
    p.feed(text)
    p.flush()
    blocks = p.main_blocks if sum(len(b[1]) for b in p.main_blocks) > 400 else p.main_blocks + p.blocks
    return {"title": re.sub(r"\s+", " ", p.title).strip() or final, "site": site_of(final), "url": final, "blocks": blocks[:300]}


# What was found last per query, so the quick answer needs no second search.
FOUND = {}
FOUND_LOCK = threading.Lock()


def remember(q, results):
    with FOUND_LOCK:
        FOUND[q.lower()] = (time.time(), results[:10])
        for k in [k for k, (t, _) in FOUND.items() if time.time() - t > 600]:
            FOUND.pop(k, None)


def sources_for(q):
    with FOUND_LOCK:
        hit_ = FOUND.get(q.lower())
    if hit_:
        return hit_[1]
    _, data, _ = ask("/search", {"q": q, "format": "json", "categories": "general", "pageno": 1})
    return ((data or {}).get("results") or [])[:10] if isinstance(data, dict) else []


def quick_answer(q, send, address, model):
    """Streams the model's answer from the top results, numbered like the sources it cites."""
    found = [r for r in sources_for(q) if r.get("url")][:6]
    send("sources", [{"n": i + 1, "title": html.unescape(str(r.get("title") or r["url"])), "url": r["url"]} for i, r in enumerate(found)])
    if not found:
        return send("done", "Nothing to answer from.")
    listing = "\n\n".join(f"[{i + 1}] {html.unescape(str(r.get('title') or ''))} ({r['url']})\n{html.unescape(str(r.get('content') or ''))}"
                          for i, r in enumerate(found))
    body = json.dumps({"model": model, "stream": True, "think": False, "options": {"num_predict": 450, "temperature": .2},
                       "messages": [{"role": "system", "content":
                                     "You answer a web search. Use only the numbered sources given. Cite them inline as [1], [2]. "
                                     "Be direct and short: at most about 120 words, plain text, no headings. "
                                     "If the sources do not answer the question, say so in one sentence."},
                                    {"role": "user", "content": f"Question: {q}\n\nSources:\n{listing}"}]})
    parts = urlparse(address)
    conn = http.client.HTTPConnection(parts.hostname, parts.port or 11434, timeout=90)
    try:
        conn.request("POST", "/api/chat", body=body, headers={"Content-Type": "application/json"})
        res = conn.getresponse()
        if res.status != 200:
            return send("done", f"The model did not answer ({res.status}).")
        for line in res:
            try:
                chunk = json.loads(line)
            except ValueError:
                continue
            piece = (chunk.get("message") or {}).get("content") or ""
            if piece:
                send("text", piece)
            if chunk.get("done"):
                break
    finally:
        conn.close()
    send("done", "")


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
            f'<ul class=suggest></ul><button type=submit aria-label="Search">{site_ui.icon("search")}<span>Search</span></button></form>')


def recent(name):
    """The home page's recent searches, or the switch that turns remembering them on."""
    e = html.escape
    if not sites_file(name):
        return ""
    h = history_of(name)
    if not h["on"]:
        return '<div class=recent><button type=button data-hist=on>Remember my searches</button></div>'
    chips = "".join(f'<span class=chip><a href="{e(link(x))}">{e(x)}</a><button type=button data-hist=forget data-q="{e(x)}" title="Forget">×</button></span>'
                    for x in h["items"][:12])
    return (f'<div class=recent>{chips or "<span class=mute>No searches yet.</span>"}'
            f'<span class=hist-acts><button type=button data-hist=clear>clear</button>'
            f'<button type=button data-hist=off>stop remembering</button></span></div>')


def home(name):
    own = " ".join(f"<code>!{b}</code>" for b in BANGS)
    body = (f'<div class=home><div class="mark big">{site_ui.logo()}</div>{box(autofocus=True)}{recent(name)}'
            f'<div class=hint><kbd>/</kbd> to search · <kbd>j</kbd> <kbd>k</kbd> to move · <kbd>1</kbd>–<kbd>9</kbd> to open · '
            f'<kbd>a</kbd> to ask · <kbd>r</kbd> to read · <kbd>b</kbd> to block<br>'
            f'<code>!w</code> <code>!gh</code> <code>!yt</code> to pick an engine · <code>!!g</code> to go straight there · '
            f'mine: {own} · end with <code>?</code> for a quick answer</div></div>')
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


def hit(r, i=0, signed_in=False, prefs=DEFAULTS):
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
    if parts.scheme in ("http", "https") and prefs["tools"]:
        meta.append(f'<a class=tool href="https://web.archive.org/web/2/{e(url)}" rel="noreferrer noopener" title="The Wayback Machine\'s copy">archived</a>')
        meta.append(f'<a class=tool data-read="{e(url)}" href="/read?url={quote(url, safe="")}" title="Read its text here (r)">read</a>')
    more = "".join(f'<a href="{e(m.get("url") or "")}" rel="noreferrer noopener">{text(m.get("title") or m.get("url") or "")}</a>'
                   for m in r.get("_more") or [])
    inner = (f'{head}{f"<p>{text(content)}</p>" if content else ""}'
             f'{f"<div class=sub>{more}</div>" if more else ""}<div class=meta>{"".join(meta)}</div>')
    rank = controls(url, said) if signed_in and prefs["rank"] else ""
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


def get_json(url, body=None, headers=None, timeout=6):
    """A JSON API on the public web, GET or POST."""
    import urllib.request
    req = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None, method="POST" if body is not None else "GET",
                                 headers={"User-Agent": "search.bresilla.com", "Accept": "application/json",
                                          **({"Content-Type": "application/json"} if body is not None else {}), **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as res:
        return json.loads(res.read(8 * 1024 * 1024))


# Papers: OpenAlex's research articles, preprints and reviews, abstracts included.
SINCE = {"day": 1, "week": 7, "month": 31, "year": 365}


def papers(q, pageno, when):
    filters = ["type:article|preprint|review"]
    if when in SINCE:
        filters.append(f"from_publication_date:{datetime.date.today() - datetime.timedelta(days=SINCE[when])}")
    url = "https://api.openalex.org/works?" + urlencode({
        "search": q, "filter": ",".join(filters), "per-page": 20, "page": pageno,
        "select": "id,title,publication_year,publication_date,type,doi,cited_by_count,primary_location,open_access,authorships,abstract_inverted_index"})
    try:
        data = get_json(url, timeout=12)
    except (OSError, ValueError) as error:
        return 200, {"results": [], "unresponsive_engines": [["openalex", type(error).__name__]]}, None
    out = []
    for w in data.get("results") or []:
        words = w.get("abstract_inverted_index") or {}
        spots = sorted((at, word) for word, ats in words.items() for at in ats)
        loc = w.get("primary_location") or {}
        out.append({"title": w.get("title") or "", "url": w.get("doi") or loc.get("landing_page_url") or w.get("id"),
                    "abstract": " ".join(word for _, word in spots), "year": w.get("publication_year"), "type": w.get("type"),
                    "venue": ((loc.get("source") or {}).get("display_name") or ""), "cites": w.get("cited_by_count") or 0,
                    "pdf": (w.get("open_access") or {}).get("oa_url") or "", "doi": w.get("doi") or "",
                    "authors": [((a.get("author") or {}).get("display_name") or "") for a in (w.get("authorships") or [])]})
    return 200, {"results": out, "number_of_results": (data.get("meta") or {}).get("count") or 0}, None


def paper(r, i=0):
    e = html.escape
    names = [a for a in r["authors"] if a]
    who = ", ".join(names[:4]) + (f" + {len(names) - 4} more" if len(names) > 4 else "")
    facts = [x for x in (r["venue"], str(r["year"] or ""), r["type"], f'{r["cites"]:,} citations' if r["cites"] else "") if x]
    links = "".join(f'<a class=tool href="{e(u)}" rel="noreferrer noopener">{label}</a>'
                    for u, label in ((r["pdf"], "PDF"), (r["doi"], "DOI")) if u)
    abstract = f'<p class=abstract title="Show all">{e(r["abstract"])}</p>' if r["abstract"] else '<p class="abstract none">No abstract.</p>'
    return (f'<div class="hit paper" style="--i:{min(i, 14)}"><h3><a href="{e(r["url"] or "")}" rel="noreferrer noopener">{e(r["title"])}</a></h3>'
            f'<div class=authors>{e(who)}</div><div class=meta><span>{" · ".join(e(x) for x in facts)}</span>{links}</div>{abstract}</div>')


# 3D: models from the sites' own APIs, with pictures, then the other sites from the web search.
POLYHAVEN = {"at": 0, "assets": {}}


def from_sketchfab(q, pageno):
    data = get_json("https://api.sketchfab.com/v3/search?" + urlencode({"type": "models", "q": q, "count": 12, "cursor": (pageno - 1) * 12}))
    out = []
    for m in data.get("results") or []:
        imgs = sorted((x for x in (m.get("thumbnails") or {}).get("images") or [] if x.get("width", 0) >= 400), key=lambda x: x["width"])
        out.append({"title": m.get("name") or "", "url": m.get("viewerUrl") or "", "thumb": imgs[0]["url"] if imgs else "",
                    "by": (m.get("user") or {}).get("displayName") or "", "likes": m.get("likeCount") or 0,
                    "note": "downloadable" if m.get("isDownloadable") else "", "site": "sketchfab.com"})
    return out


def from_printables(q, pageno):
    query = ("query($q:String!,$o:Int){ searchPrints2(query:$q, limit:12, offset:$o){ items { id name slug likesCount "
             "image { filePath } user { publicUsername } } } }")
    data = get_json("https://api.printables.com/graphql/", {"query": query, "variables": {"q": q, "o": (pageno - 1) * 12}},
                    {"Origin": "https://www.printables.com"})
    items = ((data.get("data") or {}).get("searchPrints2") or {}).get("items") or []
    return [{"title": m.get("name") or "", "url": f"https://www.printables.com/model/{m['id']}-{m.get('slug', '')}",
             "thumb": f"https://media.printables.com/{m['image']['filePath']}" if (m.get("image") or {}).get("filePath") else "",
             "by": (m.get("user") or {}).get("publicUsername") or "", "likes": m.get("likesCount") or 0, "note": "free · printable",
             "site": "printables.com"} for m in items if m.get("id")]


def from_polyhaven(q, pageno):
    if time.time() - POLYHAVEN["at"] > 3600:
        POLYHAVEN["assets"], POLYHAVEN["at"] = get_json("https://api.polyhaven.com/assets?type=models", timeout=10), time.time()
    words = [w for w in q.lower().split() if w]
    found = [(k, a) for k, a in POLYHAVEN["assets"].items()
             if all(w in " ".join([k, a.get("name", "")] + a.get("tags", []) + a.get("categories", [])).lower() for w in words)]
    found = found[(pageno - 1) * 8: pageno * 8]
    return [{"title": a.get("name") or k, "url": f"https://polyhaven.com/a/{k}", "thumb": f"https://cdn.polyhaven.com/asset_img/thumbs/{k}.png?width=480",
             "by": ", ".join((a.get("authors") or {}).keys()), "likes": 0, "note": "free · CC0", "site": "polyhaven.com"} for k, a in found]


def models(q, params, pageno):
    asks = {name: POOL.submit(make, q, pageno) for name, make in
            (("sketchfab", from_sketchfab), ("printables", from_printables), ("polyhaven", from_polyhaven))}
    web = POOL.submit(site_tab, q, params, [s for s in SITE_TABS["models"] if s not in ("sketchfab.com", "printables.com", "polyhaven.com")])
    lists, slow = [], []
    for name, f in asks.items():
        try:
            lists.append(f.result(timeout=10))
        except (Late, OSError, ValueError, KeyError) as error:
            slow.append([name, type(error).__name__])
    merged = [m for row in range(max((len(x) for x in lists), default=0)) for x in lists if row < len(x) for m in [x[row]]]
    try:
        _, data, _ = web.result(timeout=14)
        merged += [{"title": r.get("title") or "", "url": r.get("url") or "", "thumb": r.get("thumbnail") or r.get("img_src") or "",
                    "by": "", "likes": 0, "note": "", "site": site_of(r.get("url") or "")} for r in data.get("results") or []]
        slow += data.get("unresponsive_engines") or []
    except Late:
        slow.append(["web", "timeout"])
    return 200, {"results": merged, "unresponsive_engines": slow}, None


def model(r, i=0):
    e = html.escape
    icon = favicon("https://" + r["site"]) if r["site"] else ""
    pic = (f'<img src="{e(signed("/image_proxy", r["thumb"]))}" alt="" loading=lazy>' if r["thumb"]
           else f'<span class=noimg>{f"<img src=\"{e(icon)}\" alt=\"\">" if icon else ""}</span>')
    facts = [x for x in (r["by"] and f'by {r["by"]}', f'♥ {r["likes"]:,}' if r["likes"] else "", r["note"]) if x]
    return (f'<a class="vid model" href="{e(r["url"])}" rel="noreferrer noopener" style="--i:{min(i, 30)}">'
            f'<span class=frame>{pic}</span><span class=vt>{e(r["title"])}</span>'
            f'<span class=vm>{" · ".join(e(x) for x in facts)}</span><span class=vs>{e(r["site"].removeprefix("www."))}</span></a>')


def site_tab(q, params, chosen):
    """The chosen sites in groups of four (site:a OR site:b …), asked at the same time; only their results kept, taken in turns."""
    groups = [chosen[i:i + 4] for i in range(0, len(chosen), 4)]
    asks = [POOL.submit(ask, "/search", {**params, "categories": "general",
                                         "q": f"{q} ({' OR '.join(f'site:{s}' for s in g)})"}) for g in groups]
    lists, slow = [], []
    for group, f in zip(groups, asks):
        try:
            _, data, _ = f.result(timeout=12)
        except (Late, OSError):
            slow += group
            continue
        found = (data or {}).get("results") or [] if isinstance(data, dict) else []
        mine = {s: "raise" for s in group}
        lists.append([r for r in found if verdict(r.get("url") or "", mine) == "raise"])
    merged, seen = [], set()
    for row in range(max((len(x) for x in lists), default=0)):
        for found in lists:
            if row < len(found) and found[row].get("url") not in seen:
                seen.add(found[row].get("url"))
                merged.append(found[row])
    return 200, {"results": merged, "unresponsive_engines": slow}, None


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
    to = own_bang(q)
    if to:
        return 302, to
    params = {"q": q, "format": "json", "categories": category, "pageno": pageno}
    if when:
        params["time_range"] = when
    signed_in = bool(sites_file(name))
    prefs = prefs_of(name)
    first_web = category == "general" and pageno == 1 and not q.startswith("!")
    # Asked beside the search itself: images and videos for the strips, and my own things.
    extra = {}
    if first_web:
        if prefs["strips"]:
            for kind in ("images", "videos"):
                extra[kind] = POOL.submit(ask, "/search", tune(params, kind, prefs["off"]))
        if signed_in and prefs["yours"]:
            extra["repos"] = POOL.submit(own_repos, q)
            extra["work"] = POOL.submit(own_work, q)
    if category == "science":
        status, data, redirect = papers(q, pageno, when)
    elif category == "models":
        status, data, redirect = models(q, tune(params, "general", prefs["off"]), pageno)
    elif category in SITE_TABS:
        status, data, redirect = site_tab(q, tune(params, "general", prefs["off"]), SITE_TABS[category])
    else:
        status, data, redirect = ask("/search", tune(params, category, prefs["off"]))
    if redirect:
        for f in extra.values():
            f.cancel()
        return 302, redirect
    strips = {}
    for kind, f in extra.items():
        try:
            got = f.result(timeout=STRIP_WAIT)
        except (Late, OSError, ValueError, ssl.SSLError):
            continue
        if kind in ("repos", "work"):
            strips[kind] = got
        elif isinstance(got[1], dict):
            strips[kind] = got[1].get("results") or []
    sites = sites_of(name)
    if signed_in and pageno == 1:
        change_history(name, "add", q)
    here = link(q, c=category, t=when, p=pageno)
    tabs = site_ui.tabs([(link(q, c=key, t=when), label, ico, None, None, key == category) for key, label, ico in CATEGORIES])
    times = "".join(f'<a href="{e(link(q, c=category, t=key))}" class="{"on" if key == when else ""}">{e(label)}</a>'
                    for key, label in TIMES)
    band = f'<div class="band qband"><div class="head">{box(q, category)}</div>{tabs}</div>'
    if not isinstance(data, dict):
        body = (f'{band}'
                f'<div class=empty>searx did not answer ({status}). Try again in a moment.</div>')
        return 200, page(q, body, name, here)
    results, hidden = rerank(data.get("results") or [], sites)
    if category == "general":
        remember(q, results)
        if prefs["group"]:
            results = grouped(results)
    found = data.get("number_of_results") or 0
    summary = f'{len(results)} results' + (f' of about {found:,}' if found and found > len(results) else "")
    main = local_answer(q) if first_web and prefs["answers"] else ""
    if first_web and prefs["ai"] and prefs["ollama"]:
        auto = " data-auto=1" if prefs["ai_auto"] and q.rstrip().endswith("?") else ""
        main += (f'<div class=ai data-q="{e(q)}"{auto}><button type=button class=ask>✦ Quick answer'
                 f' <kbd>a</kbd></button><div class=said></div><ol class=cites></ol></div>')
    main += yours((strips.get("work") or []) + (strips.get("repos") or []))
    main += "".join(answer(a) for a in data.get("answers") or [])
    corrections = [c for c in data.get("corrections") or [] if isinstance(c, str)]
    if corrections:
        main += '<div class=did>Did you mean ' + ", ".join(
            f'<a href="{e(link(c, c=category, t=when))}">{e(c)}</a>' for c in corrections[:3]) + "?</div>"
    if category == "images":
        main += f'<div class=images>{"".join(image(r, i) for i, r in enumerate(results))}</div>'
    elif category == "videos":
        main += f'<div class=videos>{"".join(video(r, i) for i, r in enumerate(results))}</div>'
    elif category == "models":
        main += f'<div class=videos>{"".join(model(r, i) for i, r in enumerate(results))}</div>'
    elif category == "science":
        main += "".join(paper(r, i) for i, r in enumerate(results))
    else:
        pictures = strip_images(q, rerank(strips.get("images") or [], sites)[0])
        clips = strip_videos(q, rerank(strips.get("videos") or [], sites)[0])
        for i, r in enumerate(results):
            main += hit(r, i, signed_in, prefs)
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
    if category not in ("images", "videos", "models"):
        side += elsewhere(q) + sources(results)
    body = (f'{band}<div class=filters>{times}<span class=count>{e(summary)}</span></div>'
            f'<div class="layout{" wide" if category in ("images", "videos", "models") else ""}"><div><div class=results>{main}</div><div class=pages>{nav}</div>{slow_note}</div>'
            f'<aside>{side}</aside></div>')
    return 200, page(q, body, name, here)


def engines_page(name):
    """searx's engines; the ones it runs get a switch, so each user can leave some out."""
    e = html.escape
    engines = engine_list()
    off = set(prefs_of(name)["off"]) if sites_file(name) else set()
    running = sorted((x for x in engines if x.get("enabled")), key=lambda x: ((x.get("categories") or ["~"])[0], x["name"]))
    idle = sorted(x["name"] for x in engines if not x.get("enabled"))
    groups = {}
    for x in running:
        groups.setdefault((x.get("categories") or ["other"])[0], []).append(x)
    sections = ""
    for cat, items in groups.items():
        rows = "".join(
            f'<label class=switch><input type=checkbox data-engine="{e(x["name"])}"{"" if x["name"] in off else " checked"}'
            f'{"" if sites_file(name) else " disabled"}><span class=knob></span><span class=what><b>{e(x["name"])}</b>'
            f'<span>{e(", ".join(x.get("categories") or []))}</span></span></label>' for x in items)
        sections += site_ui.section(cat.capitalize(), f'<div class="switches engines">{rows}</div>')
    if idle:
        sections += site_ui.section("Not run by searx", f'<div class=mute>{e(", ".join(idle))}</div>')
    body = (site_ui.band("Engines", "search", summary=f"{len(running) - len(off & {x['name'] for x in running})} of {len(running)} on for you · "
                         f'<a href="{SOURCE}">searx source</a> (AGPL-3.0)') + sections)
    return page("engines", body, name, "/engines", active="engines")


def reader_body(got):
    e = html.escape
    if got.get("error"):
        return f'<div class=empty>Could not read it: {e(got["error"])} · <a href="{e(got.get("url", ""))}" rel="noreferrer noopener">open the page</a></div>'
    tags = {"h": "h3", "li": "li", "pre": "pre", "q": "blockquote", "p": "p"}
    text = "".join(f'<{tags[t]}>{e(s)}</{tags[t]}>' for t, s in got["blocks"]) or '<div class=empty>No readable text on this page.</div>'
    return (f'<article class=reader><div class=where>{e(got["site"])}</div><h2>{e(got["title"])}</h2>'
            f'<a class=orig href="{e(got["url"])}" rel="noreferrer noopener">open the original →</a>{text}</article>')


def reader_page(got, name):
    return page(got.get("title") or "read", f'<div class=readwrap>{reader_body(got)}</div>', name, "/read")


def settings_page(name):
    e = html.escape
    if not sites_file(name):
        body = site_ui.band("Settings", "settings") + '<div class=empty>Sign in to change settings.</div>'
        return page("settings", body, name, "/settings", active="settings")
    p = prefs_of(name)
    switches = "".join(
        f'<label class=switch><input type=checkbox data-pref="{key}"{" checked" if p[key] else ""}>'
        f'<span class=knob></span><span class=what><b>{e(title)}</b><span>{e(about)}</span></span></label>'
        for key, title, about in FEATURES)
    address = p["ollama"].removeprefix("http://")
    model = (f'<div class=field><label for=addr>Ollama</label><input id=addr value="{e(address)}" placeholder="lama.netbird:11434" spellcheck=false>'
             f'<button type=button class=test>Load models</button></div>'
             f'<div class=field><label for=model>Model</label><select id=model data-now="{e(p["model"])}">'
             f'<option value="{e(p["model"])}">{e(p["model"])}</option></select>'
             f'<button type=button class=save>Save</button></div>'
             f'<div class=note>Any NetBird machine by name or address, like <code>tron.netbird:11434</code>; '
             f'hive lets search reach them on port 11434 only. <span class=state></span></div>')
    body = (site_ui.band("Settings", "settings", summary="saved for your login; switches take effect on the next search")
            + site_ui.section("Features", f'<div class=switches>{switches}</div>')
            + site_ui.section("Quick answer model", f'<div class=model-form>{model}</div>'))
    return page("settings", body, name, "/settings", active="settings")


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
        """POST /sites {site, act} and /history {act, q}: only from this site's own pages, for the signed-in user."""
        name = self.headers.get("X-Forwarded-Preferred-Username")
        same = self.headers.get("Sec-Fetch-Site") == "same-origin" or self.headers.get("Origin") == f"https://{DOMAIN}"
        path = urlparse(self.path).path
        bad = lambda: self.reply(400, json.dumps({"error": "bad request"}), "application/json")
        if path not in ("/sites", "/history", "/settings") or not same or not sites_file(name):
            return self.reply(403, json.dumps({"error": "not allowed"}), "application/json")
        try:
            size = min(int(self.headers.get("Content-Length") or 0), 4096)
            body = json.loads(self.rfile.read(size) or b"{}")
            act = str(body.get("act", ""))
        except (ValueError, AttributeError):
            return bad()
        if path == "/settings":
            changes = {k: body[k] for k, _, _ in FEATURES if isinstance(body.get(k), bool)}
            if "engine" in body:
                engine = str(body["engine"])
                if engine not in {x["name"] for x in engine_list()} or not isinstance(body.get("on"), bool):
                    return bad()
                off = [x for x in prefs_of(name)["off"] if x != engine] + ([] if body["on"] else [engine])
                changes["off"] = sorted(off)
            if "ollama" in body:
                address, why = ollama_address(str(body["ollama"]))
                if address is None:
                    return self.reply(400, json.dumps({"error": why}), "application/json")
                changes["ollama"] = address
            if "model" in body:
                model = str(body["model"]).strip()
                if len(model) > 100 or not re.fullmatch(r"[\w.:/-]*", model):
                    return bad()
                changes["model"] = model
            return self.reply(200, json.dumps(save_prefs(name, changes)), "application/json")
        if path == "/history":
            if act not in ("on", "off", "clear", "forget"):
                return bad()
            h = change_history(name, act, str(body.get("q", ""))[:300])
            return self.reply(200, json.dumps(h), "application/json")
        site = str(body.get("site", "")).lower().strip()
        if not site or len(site) > 253 or not all(c.isalnum() or c in ".-" for c in site) or act not in VERDICTS | {"clear"}:
            return bad()
        sites = set_site(name, site, act)
        self.reply(200, json.dumps({"site": site, "act": sites.get(site)}), "application/json")

    def stream_answer(self, q, address, model):
        """Server-sent events: the sources first, then the answer as it is written."""
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()

        def send(event, data):
            self.wfile.write(f"event: {event}\ndata: {json.dumps(data)}\n\n".encode())
            self.wfile.flush()
        try:
            quick_answer(q, send, address, model)
        except (OSError, ValueError) as error:
            try:
                send("done", f"The model could not be reached ({type(error).__name__}).")
            except OSError:
                pass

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
        if url.path in ("/read", "/read.json"):
            target = (query.get("url") or [""])[0]
            try:
                got = read_page(target)
            except (OSError, ValueError, ssl.SSLError, http.client.HTTPException) as error:
                got = {"error": str(error) or type(error).__name__, "url": target}
            if url.path == "/read.json":
                return self.reply(200, json.dumps(got), "application/json")
            return self.reply(200, reader_page(got, name))
        if url.path == "/answer":
            q = (query.get("q") or [""])[0].strip()
            prefs = prefs_of(name)
            address, _ = ollama_address(prefs["ollama"])
            if not prefs["ai"] or not address or not q:
                return self.reply(404, "no model", "text/plain")
            return self.stream_answer(q, address, prefs["model"])
        if url.path == "/settings":
            return self.reply(200, settings_page(name))
        if url.path == "/settings/models":
            address, why = ollama_address((query.get("address") or [""])[0])
            if not address:
                return self.reply(200, json.dumps({"error": why or "no address"}), "application/json")
            try:
                return self.reply(200, json.dumps({"models": ollama_models(address)}), "application/json")
            except (OSError, ValueError) as error:
                return self.reply(200, json.dumps({"error": f"no answer from {address} ({type(error).__name__})"}), "application/json")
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
