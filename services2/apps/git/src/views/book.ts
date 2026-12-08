import { escapeHtml, pill } from "../../../../lib";
import { parseRepositoryBook, renderMarkdown, type BookItem } from "../markdown";
import { repoHref, type GitRepo, type GitSnapshot } from "../types";
import { csrfField, fmtWhen, gitBtn, gitIcon, gitReveal, relTime, repoShell, type ViewContext } from "./layout";

function encodePath(relPath: string): string {
  return relPath
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function containsSlug(item: BookItem, currentSlug: string): boolean {
  if (currentSlug && item.slug === currentSlug) return true;
  return item.children.some((child) => containsSlug(child, currentSlug));
}

function renderBookItems(items: readonly BookItem[], base: string, currentSlug: string): string {
  const e = escapeHtml;
  const rows = items
    .map((item) => {
      if (item.kind === "part") {
        return `<li><span class="repo-book-row repo-book-label" data-book-title="${e(item.title)}">${e(item.title)}</span></li>`;
      }
      if (item.kind === "divider") {
        return `<li class="repo-book-divider"><hr></li>`;
      }
      if (item.kind === "draft" || !item.slug) {
        if (item.children.length) {
          const openAttr = containsSlug(item, currentSlug) ? " open" : "";
          return (
            `<li><details${openAttr}>` +
            `<summary class="repo-book-row mute" data-book-title="${e(item.title)}">${gitIcon("chevron-right", 13)}<span>${e(item.title)}</span></summary>` +
            renderBookItems(item.children, base, currentSlug) +
            `</details></li>`
          );
        }
        return `<li><span class="repo-book-row mute" data-book-title="${e(item.title)}">${e(item.title)}</span></li>`;
      }
      const href = `${base}/wiki/${encodePath(item.slug)}`;
      const isCurrent = item.slug === currentSlug;
      const curAttr = isCurrent ? ' aria-current="page"' : "";
      if (item.children.length) {
        const openAttr = containsSlug(item, currentSlug) ? " open" : "";
        return (
          `<li><details${openAttr}>` +
          `<summary class="repo-book-row" data-book-title="${e(item.title)}">${gitIcon("chevron-right", 13)}<a href="${href}"${curAttr}>${e(item.title)}</a></summary>` +
          renderBookItems(item.children, base, currentSlug) +
          `</details></li>`
        );
      }
      return `<li><a class="repo-book-row" data-book-title="${e(item.title)}" href="${href}"${curAttr}>${e(item.title)}</a></li>`;
    })
    .join("");
  return `<ul class="repo-book-items">${rows}</ul>`;
}

/* Renders repository Book (book/docs/wiki TOML manifest) or classic Wiki pages. */
export function renderBookOrWikiPage(
  ctx: ViewContext,
  snap: GitSnapshot,
  repo: GitRepo,
  opts: { chapterSlug: string; forceWiki: boolean; wikiSlug: string },
): string {
  const e = escapeHtml;
  const base = `${repoHref(repo.owner, repo.name)}/-`;
  const book = parseRepositoryBook(repo.files);

  if (book && !opts.forceWiki) {
    const cleanSlug = opts.chapterSlug.replace(/^\/+|\/+$/g, "").replace(/\.md$/i, "");
    const foundIdx = cleanSlug
      ? book.flat.findIndex((c) => c.slug === cleanSlug || c.path === opts.chapterSlug)
      : 0;
    const activeIdx = foundIdx >= 0 ? foundIdx : 0;
    const current = book.flat[activeIdx] ?? book.flat[0]!;
    const file = repo.files.find((f) => f.path === current.path);
    const prev = activeIdx > 0 ? book.flat[activeIdx - 1]! : null;
    const next = activeIdx + 1 < book.flat.length ? book.flat[activeIdx + 1]! : null;

    const sidebar =
      `<aside class="repo-book-sidebar">` +
      `<div class="repo-book-name">${gitIcon("book", 16)}<a href="${base}/wiki">${e(book.title)}</a></div>` +
      `<input type="search" class="repo-book-filter" placeholder="Filter chapters" aria-label="Filter chapters" aria-controls="repo-book-nav">` +
      `<nav id="repo-book-nav" aria-label="Chapters" class="repo-book-chapters">` +
      renderBookItems(book.items, base, current.slug) +
      `<p class="repo-book-empty" hidden>No matching chapters.</p>` +
      `</nav>` +
      `<a class="repo-book-wiki-link" href="${base}/wiki?view=pages">${gitIcon("list", 14)}<span>Wiki pages</span></a>` +
      `</aside>`;

    const pagination =
      prev || next
        ? `<nav class="repo-book-pagination" aria-label="Chapter navigation">` +
          (prev
            ? `<a href="${base}/wiki/${encodePath(prev.slug)}" rel="prev"><span class="mute">&larr;</span><span>${e(prev.title)}</span></a>`
            : "") +
          (next
            ? `<a href="${base}/wiki/${encodePath(next.slug)}" rel="next"><span>${e(next.title)}</span><span class="mute">&rarr;</span></a>`
            : "") +
          `</nav>`
        : "";

    const bodyMd = file?.content ?? `_Chapter file \`${current.path}\` not found on \`${repo.default_branch}\`._`;

    const article =
      `<div class="repo-book-page">` +
      `<article class="prose">${renderMarkdown(bodyMd, { repoBase: base })}</article>` +
      pagination +
      `</div>`;

    return repoShell(ctx, snap, repo, "wiki", `<div class="repo-book">${sidebar}${article}</div>`);
  }

  const targetSlug = (opts.wikiSlug || "home").toLowerCase();
  const page = repo.wiki_pages.find((p) => p.slug.toLowerCase() === targetSlug) ?? repo.wiki_pages[0] ?? null;

  const editForm =
    `<form class="stack" method="post" action="${base}/wiki/save">${csrfField(ctx.csrfToken)}` +
    `<div class="fields">` +
    `<label>slug</label><input name="slug" required value="${e(page?.slug ?? "Home")}" placeholder="Home">` +
    `<label>title</label><input name="title" required value="${e(page?.title ?? "Home")}" placeholder="Page title">` +
    `</div>` +
    `<textarea name="content" required placeholder="Write wiki page content in Markdown…">${e(page?.content ?? "")}</textarea>` +
    `<div class="actions"><button>Save wiki page</button></div></form>`;

  const deleteForm =
    ctx.identity.user && page
      ? `<form class="inline" method="post" action="${base}/wiki/${encodeURIComponent(page.slug)}/delete">${csrfField(ctx.csrfToken)}` +
        `<button class="small danger">${gitIcon("trash", 14)}<span>Delete Wiki Page</span></button></form>`
      : "";

  const toolbar =
    `<div class="toolbar">` +
    (book ? gitBtn(`${base}/wiki`, `Back to ${book.title}`, "book", { ghost: true }) : "") +
    (ctx.identity.user ? gitReveal("New / Edit Wiki Page", editForm, { icon: "plus" }) : "") +
    deleteForm +
    `</div>`;

  const pageItems = repo.wiki_pages.length
    ? `<ul class="repo-book-items">` +
      repo.wiki_pages
        .map((p) => {
          const active = page && p.slug === page.slug;
          const href = `${base}/wiki?view=pages&page=${encodeURIComponent(p.slug)}`;
          return `<li><a class="repo-book-row" href="${href}"${active ? ' aria-current="page"' : ""}>${e(p.title)}</a></li>`;
        })
        .join("") +
      `</ul>`
    : `<p class="mute" style="padding:0 .5rem">No pages yet.</p>`;

  const wikiSidebar =
    `<aside class="repo-book-sidebar">` +
    `<div class="repo-book-name">${gitIcon("book", 15)}<span>Wiki pages</span>${pill("none", String(repo.wiki_pages.length))}</div>` +
    `<nav aria-label="Wiki pages" class="repo-book-chapters">${pageItems}</nav>` +
    (book ? `<a class="repo-book-wiki-link" href="${base}/wiki">${gitIcon("book", 14)}<span>Back to ${e(book.title)}</span></a>` : "") +
    `</aside>`;

  const wikiMain = page
    ? `<div class="repo-book-page"><div class="gbox">` +
      `<div class="gbox-head"><span>${e(page.title)}</span><span class="mute" style="font-weight:400;font-size:var(--site-font-small)" title="${e(fmtWhen(page.updated_at))}">Updated ${e(relTime(page.updated_at))} by <a href="/u/${encodeURIComponent(page.updated_by)}">${e(page.updated_by)}</a></span></div>` +
      `<article class="gbox-body repo-book-article prose">${renderMarkdown(page.content, { repoBase: base })}</article>` +
      `</div></div>`
    : `<div class="repo-book-page"><div class="gbox"><div class="gbox-body empty">No wiki pages yet.</div></div></div>`;

  return repoShell(ctx, snap, repo, "wiki", `${toolbar}<div class="repo-book">${wikiSidebar}${wikiMain}</div>`);
}
