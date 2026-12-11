import { escapeHtml } from "../../../lib";
import { highlightCode } from "./highlight";
import type { RepoFile } from "./types";

export interface MarkdownOptions {
  repoBase?: string;
}

export interface TocHeading {
  level: number;
  text: string;
  id: string;
}

export interface BookItem {
  kind?: "chapter" | "part" | "divider" | "draft";
  title: string;
  path: string;
  slug: string;
  children: BookItem[];
}

export interface BookFlatEntry {
  title: string;
  path: string;
  slug: string;
  depth: number;
}

export interface RepositoryBook {
  title: string;
  manifestPath: string;
  srcDir: string;
  items: BookItem[];
  flat: BookFlatEntry[];
}

const ALERT_TITLES: Record<string, string> = {
  note: "Note",
  tip: "Tip",
  important: "Important",
  warning: "Warning",
  caution: "Caution",
};

function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function stripInlineMarkdown(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .trim();
}

function createSlugger(): (text: string) => string {
  const seen = new Map<string, number>();
  return (text: string): string => {
    const base = slugifyHeading(text) || "section";
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}-${count}`;
  };
}

function formatEmphasis(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>")
    .replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, "<em>$1</em>");
}

function renderInline(raw: string, opts?: MarkdownOptions): string {
  const slots: string[] = [];
  const stash = (html: string): string => `\x00${slots.push(html) - 1}\x00`;

  const cleaned = raw.replaceAll("\x00", "");
  const codeProtected = cleaned.replace(/`([^`\n]+)`/g, (_, code: string) =>
    stash(`<code>${escapeHtml(code)}</code>`),
  );

  let out = escapeHtml(codeProtected);

  out = out.replace(
    /!\[([^\]]*)\]\(((?:https?:\/\/|\/|\.\.?\/)[^)\s\x00]+)\)/g,
    (match: string, alt: string, src: string) => {
      if (src.includes("\x00")) return match;
      return stash(`<img src="${src}" alt="${alt.replaceAll("\x00", "")}" loading="lazy">`);
    },
  );

  out = out.replace(
    /\[([^\]]+)\]\(((?:https?:\/\/|\/|\.\.?\/|#)[^)\s\x00]*)\)/g,
    (match: string, label: string, href: string) => {
      if (href.includes("\x00")) return match;
      const ext = href.startsWith("http") ? ' target="_blank" rel="noreferrer noopener"' : "";
      return stash(`<a href="${href}"${ext}>${formatEmphasis(label)}</a>`);
    },
  );

  out = out.replace(/(^|[\s(])(https?:\/\/[^\s<>"')\]\x00]+)/g, (match: string, prefix: string, rawUrl: string) => {
    const trimmed = rawUrl.replace(/[.,;:!?]+$/, "");
    if (trimmed.includes("\x00")) return match;
    const tail = rawUrl.slice(trimmed.length);
    return `${prefix}${stash(`<a href="${trimmed}" target="_blank" rel="noreferrer noopener">${trimmed}</a>`)}${tail}`;
  });

  if (opts?.repoBase) {
    const base = escapeHtml(opts.repoBase.replace(/\/+$/, ""));
    out = out.replace(/(^|[\s([,])#(\d+)\b/g, (_, prefix: string, num: string) =>
      `${prefix}${stash(`<a class="md-ref" href="${base}/issues/${num}">#${num}</a>`)}`,
    );
    out = out.replace(
      /(^|[\s([,])@([A-Za-z0-9](?:[A-Za-z0-9._-]{0,38}[A-Za-z0-9])?)\b/g,
      (_, prefix: string, user: string) =>
        `${prefix}${stash(`<a class="md-mention" href="/u/${encodeURIComponent(user)}">@${user}</a>`)}`,
    );
  }

  out = formatEmphasis(out);

  while (/\x00(\d+)\x00/.test(out)) {
    out = out.replace(/\x00(\d+)\x00/g, (_, idx: string) => slots[Number(idx)] ?? "");
  }
  return out;
}

const COPY_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="9" y="9" width="12" height="12" rx="2"/>' +
  '<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';

function renderCodeBlock(rawCode: string, lang: string): string {
  const langCls = lang ? ` class="lang-${escapeHtml(lang)}"` : "";
  const highlighted = highlightCode(rawCode, lang);
  return (
    `<div class="md-code-wrap">` +
    `<button type="button" class="md-code-copy" title="Copy" aria-label="Copy code" data-copy-text="${escapeHtml(rawCode)}">${COPY_ICON}</button>` +
    `<pre><code${langCls}>${highlighted}</code></pre>` +
    `</div>`
  );
}

function isHorizontalRule(trimmed: string): boolean {
  return /^(?:-\s*){3,}$/.test(trimmed) || /^(?:\*\s*){3,}$/.test(trimmed) || /^(?:_\s*){3,}$/.test(trimmed);
}

function parseTableAlignments(sepLine: string): Array<"" | "left" | "center" | "right"> {
  return sepLine
    .slice(1, -1)
    .split("|")
    .map((cell) => {
      const c = cell.trim();
      const left = c.startsWith(":");
      const right = c.endsWith(":");
      if (left && right) return "center";
      if (right) return "right";
      if (left) return "left";
      return "";
    });
}

function alignAttr(align: "" | "left" | "center" | "right" | undefined): string {
  return align ? ` style="text-align:${align}"` : "";
}

/* Extracts h1-h3 headings outside fenced code blocks with unique slug IDs. */
export function extractToc(source: string): TocHeading[] {
  const lines = source.replaceAll("\r\n", "\n").split("\n");
  const slugger = createSlugger();
  const toc: TocHeading[] = [];
  let fenceChar = "";
  let fenceLen = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    const fence = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fence) {
      const marker = fence[1]!;
      if (!fenceChar) {
        fenceChar = marker[0]!;
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && trimmed.slice(marker.length).trim() === "") {
        fenceChar = "";
        fenceLen = 0;
      }
      continue;
    }
    if (fenceChar) continue;

    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (!heading) continue;
    const level = heading[1]!.length;
    const rawTitle = heading[2]!.replace(/\s+#+\s*$/, "").trim();
    const text = stripInlineMarkdown(rawTitle);
    const id = slugger(text);
    if (level <= 3) {
      toc.push({ level, text, id });
    }
  }
  return toc;
}

function renderBlocks(
  lines: readonly string[],
  opts: MarkdownOptions | undefined,
  depth: number,
  slugger: (text: string) => string,
): string {
  const out: string[] = [];
  let fenceChar = "";
  let fenceLen = 0;
  let codeLang = "";
  let codeLines: string[] = [];
  let inTable = false;
  let tableAligns: Array<"" | "left" | "center" | "right"> = [];
  let paraLines: string[] = [];
  const listStack: Array<{ tag: "ul" | "ol"; indent: number; liOpen: boolean }> = [];

  const flushParagraph = () => {
    if (!paraLines.length) return;
    out.push(`<p>${renderInline(paraLines.join(" "), opts)}</p>`);
    paraLines = [];
  };

  const closeListTo = (targetDepth: number) => {
    while (listStack.length > targetDepth) {
      const frame = listStack.pop()!;
      if (frame.liOpen) out.push("</li>");
      out.push(`</${frame.tag}>`);
    }
  };

  const closeBlocks = () => {
    flushParagraph();
    closeListTo(0);
    if (inTable) {
      out.push("</tbody></table>");
      inTable = false;
      tableAligns = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();

    const fence = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fence) {
      const marker = fence[1]!;
      if (!fenceChar) {
        closeBlocks();
        fenceChar = marker[0]!;
        fenceLen = marker.length;
        codeLang = trimmed.slice(marker.length).trim().split(/\s+/)[0] ?? "";
        codeLines = [];
        continue;
      }
      if (marker[0] === fenceChar && marker.length >= fenceLen && trimmed.slice(marker.length).trim() === "") {
        out.push(renderCodeBlock(codeLines.join("\n"), codeLang));
        fenceChar = "";
        fenceLen = 0;
        codeLang = "";
        codeLines = [];
        continue;
      }
    }
    if (fenceChar) {
      codeLines.push(line);
      continue;
    }

    if (!trimmed) {
      closeBlocks();
      continue;
    }

    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      const cells = trimmed
        .slice(1, -1)
        .split("|")
        .map((c) => c.trim());
      const next = lines[i + 1]?.trim() ?? "";
      if (!inTable && next.startsWith("|") && /^[\|\s:-]+$/.test(next)) {
        closeBlocks();
        tableAligns = parseTableAlignments(next);
        out.push(
          `<table><thead><tr>${cells
            .map((c, idx) => `<th${alignAttr(tableAligns[idx])}>${renderInline(c, opts)}</th>`)
            .join("")}</tr></thead><tbody>`,
        );
        inTable = true;
        i++;
        continue;
      }
      if (inTable) {
        out.push(
          `<tr>${cells
            .map((c, idx) => `<td${alignAttr(tableAligns[idx])}>${renderInline(c, opts)}</td>`)
            .join("")}</tr>`,
        );
        continue;
      }
    } else if (inTable) {
      out.push("</tbody></table>");
      inTable = false;
      tableAligns = [];
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      closeBlocks();
      const lvl = heading[1]!.length;
      const rawTitle = heading[2]!.replace(/\s+#+\s*$/, "").trim();
      const id = slugger(stripInlineMarkdown(rawTitle));
      out.push(
        `<h${lvl} id="${escapeHtml(id)}">${renderInline(rawTitle, opts)}` +
          `<a class="md-anchor" href="#${escapeHtml(id)}" aria-label="Link to heading">#</a></h${lvl}>`,
      );
      continue;
    }

    if (isHorizontalRule(trimmed)) {
      closeBlocks();
      out.push("<hr>");
      continue;
    }

    if (trimmed.startsWith(">")) {
      closeBlocks();
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith(">")) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ""));
        i++;
      }
      i--;
      const alertMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i.exec(quoteLines[0]?.trim() ?? "");
      if (alertMatch) {
        const kind = alertMatch[1]!.toLowerCase();
        const title = ALERT_TITLES[kind] ?? "Note";
        const bodyLines = quoteLines.slice(1);
        const inner =
          depth < 3
            ? renderBlocks(bodyLines, opts, depth + 1, slugger)
            : `<p>${renderInline(bodyLines.join(" "), opts)}</p>`;
        out.push(`<div class="md-alert ${kind}"><div class="md-alert-title">${title}</div>${inner}</div>`);
      } else {
        const inner =
          depth < 3
            ? renderBlocks(quoteLines, opts, depth + 1, slugger)
            : `<p>${renderInline(quoteLines.join(" "), opts)}</p>`;
        out.push(`<blockquote>${inner}</blockquote>`);
      }
      continue;
    }

    const ulMatch = /^(\s*)[-*+]\s+(.*)$/.exec(line);
    const olMatch = ulMatch ? null : /^(\s*)\d+\.\s+(.*)$/.exec(line);
    const listMatch = ulMatch ?? olMatch;
    if (listMatch) {
      flushParagraph();
      const tag: "ul" | "ol" = ulMatch ? "ul" : "ol";
      const indent = listMatch[1]!.replace(/\t/g, "  ").length;
      const body = listMatch[2]!;

      if (listStack.length === 0) {
        listStack.push({ tag, indent, liOpen: false });
        out.push(`<${tag}>`);
      } else if (listStack.length === 1 && indent > listStack[0]!.indent) {
        listStack.push({ tag, indent, liOpen: false });
        out.push(`<${tag}>`);
      } else {
        if (listStack.length === 2 && indent <= listStack[0]!.indent) {
          closeListTo(1);
        }
        const top = listStack[listStack.length - 1]!;
        if (top.tag !== tag) {
          closeListTo(listStack.length - 1);
          listStack.push({ tag, indent, liOpen: false });
          out.push(`<${tag}>`);
        }
      }

      const current = listStack[listStack.length - 1]!;
      if (current.liOpen) out.push("</li>");

      const taskMatch = ulMatch ? /^\[([ xX])\]\s+(.*)$/.exec(body) : null;
      if (taskMatch) {
        const checked = taskMatch[1] !== " " ? " checked" : "";
        out.push(`<li class="md-task"><input type="checkbox" disabled${checked}> ${renderInline(taskMatch[2]!, opts)}`);
      } else {
        out.push(`<li>${renderInline(body, opts)}`);
      }
      current.liOpen = true;
      continue;
    }

    closeListTo(0);
    paraLines.push(trimmed);
  }

  closeBlocks();
  if (fenceChar) {
    out.push(renderCodeBlock(codeLines.join("\n"), codeLang));
  }
  return out.join("\n");
}

/* Zero-dependency safe Markdown renderer for READMEs, books, wiki, issues, and patches. */
export function renderMarkdown(source: string, opts?: MarkdownOptions): string {
  const lines = source.replaceAll("\r\n", "\n").split("\n");
  return renderBlocks(lines, opts, 0, createSlugger());
}

function joinPosix(base: string, rel: string): string {
  const cleanRel = rel.replace(/^\.\//, "").replace(/^\/+/, "");
  if (!base || base === ".") return cleanRel;
  return `${base.replace(/\/+$/, "")}/${cleanRel}`;
}

function parseSimpleTomlString(toml: string, key: string): string | null {
  const m = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, "m").exec(toml);
  return m ? m[1]! : null;
}

function parseSummaryMd(summary: string, srcDir: string): BookItem[] {
  const roots: BookItem[] = [];
  const stack: Array<{ indent: number; item: BookItem }> = [];
  for (const rawLine of summary.replaceAll("\r\n", "\n").split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const part = /^#\s+(.+)$/.exec(trimmed);
    if (part) {
      const title = part[1]!.trim();
      if (roots.length === 0 && /^summary$/i.test(title)) continue;
      stack.length = 0;
      roots.push({ kind: "part", title, path: "", slug: "", children: [] });
      continue;
    }

    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      stack.length = 0;
      roots.push({ kind: "divider", title: "", path: "", slug: "", children: [] });
      continue;
    }

    const m = /^(\s*)[-*]\s+\[([^\]]+)\]\(([^)]*)\)/.exec(rawLine);
    if (!m) continue;
    const indent = m[1]!.replace(/\t/g, "  ").length;
    const title = m[2]!.trim();
    const rawHref = m[3]!.trim();
    const item: BookItem = rawHref
      ? {
          kind: "chapter",
          title,
          path: joinPosix(srcDir, rawHref.replace(/^\.\//, "")),
          slug: rawHref.replace(/^\.\//, "").replace(/\.md$/i, ""),
          children: [],
        }
      : { kind: "draft", title, path: "", slug: "", children: [] };

    while (stack.length && stack[stack.length - 1]!.indent >= indent) {
      stack.pop();
    }
    if (stack.length) {
      stack[stack.length - 1]!.item.children.push(item);
    } else {
      roots.push(item);
    }
    stack.push({ indent, item });
  }
  return roots;
}

function flattenItems(items: readonly BookItem[], depth = 0, out: BookFlatEntry[] = []): BookFlatEntry[] {
  for (const item of items) {
    if (item.path && item.slug && (!item.kind || item.kind === "chapter")) {
      out.push({ title: item.title, path: item.path, slug: item.slug, depth });
    }
    if (item.children.length) flattenItems(item.children, depth + 1, out);
  }
  return out;
}

const BOOK_MANIFESTS: ReadonlyArray<{ file: string; defaultSrc: string }> = [
  { file: "book/book.toml", defaultSrc: "book/src" },
  { file: "docs/docs.toml", defaultSrc: "docs" },
  { file: "wiki/wiki.toml", defaultSrc: "wiki" },
];

/* Resolves book/book.toml, docs/docs.toml, or wiki/wiki.toml on the default branch. */
export function parseRepositoryBook(files: readonly RepoFile[]): RepositoryBook | null {
  const byPath = new Map(files.map((f) => [f.path, f.content]));
  for (const candidate of BOOK_MANIFESTS) {
    const manifest = byPath.get(candidate.file);
    if (manifest === undefined) continue;
    const manifestDir = candidate.file.includes("/") ? candidate.file.slice(0, candidate.file.lastIndexOf("/")) : "";
    const title = parseSimpleTomlString(manifest, "title") || "Documentation";
    const srcOpt = parseSimpleTomlString(manifest, "src");
    const srcDir = srcOpt ? joinPosix(manifestDir, srcOpt) : candidate.defaultSrc;
    const summaryName = parseSimpleTomlString(manifest, "summary") || "SUMMARY.md";
    const summaryContent = byPath.get(joinPosix(srcDir, summaryName));
    if (!summaryContent) continue;
    const items = parseSummaryMd(summaryContent, srcDir);
    const flat = flattenItems(items);
    if (!items.length || !flat.length) continue;
    return {
      title,
      manifestPath: candidate.file,
      srcDir,
      items,
      flat,
    };
  }
  return null;
}
