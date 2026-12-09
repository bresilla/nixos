import { escapeHtml } from "../../../lib";

const LANG_MAP: Record<string, string> = {
  rs: "rust",
  rust: "rust",
  nix: "nix",
  ts: "ts",
  tsx: "ts",
  mts: "ts",
  cts: "ts",
  typescript: "ts",
  js: "js",
  jsx: "js",
  mjs: "js",
  cjs: "js",
  javascript: "js",
  lua: "lua",
  go: "go",
  golang: "go",
  py: "python",
  python: "python",
  sh: "sh",
  bash: "sh",
  zsh: "sh",
  shell: "sh",
  toml: "toml",
  json: "json",
  jsonc: "json",
  yml: "yaml",
  yaml: "yaml",
  css: "css",
  html: "html",
  htm: "html",
  xml: "html",
  svg: "html",
  md: "markdown",
  markdown: "markdown",
  fol: "fol",
};

const KEYWORDS: Record<string, ReadonlySet<string>> = {
  rust: new Set([
    "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum",
    "extern", "false", "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod",
    "move", "mut", "pub", "ref", "return", "self", "static", "struct", "super", "trait",
    "true", "type", "unsafe", "use", "where", "while",
  ]),
  nix: new Set([
    "assert", "builtins", "derivation", "else", "false", "if", "import", "in", "inherit",
    "let", "null", "or", "rec", "then", "true", "with",
  ]),
  ts: new Set([
    "abstract", "as", "async", "await", "break", "case", "catch", "class", "const",
    "continue", "debugger", "declare", "default", "delete", "do", "else", "enum", "export",
    "extends", "false", "finally", "for", "from", "function", "if", "implements", "import",
    "in", "instanceof", "interface", "is", "keyof", "let", "namespace", "new", "null", "of",
    "override", "private", "protected", "public", "readonly", "return", "satisfies", "static",
    "super", "switch", "this", "throw", "true", "try", "type", "typeof", "undefined", "var",
    "void", "while", "yield",
  ]),
  js: new Set([
    "async", "await", "break", "case", "catch", "class", "const", "continue", "debugger",
    "default", "delete", "do", "else", "export", "extends", "false", "finally", "for",
    "from", "function", "if", "import", "in", "instanceof", "let", "new", "null", "of",
    "return", "static", "super", "switch", "this", "throw", "true", "try", "typeof",
    "undefined", "var", "void", "while", "yield",
  ]),
  lua: new Set([
    "and", "break", "do", "else", "elseif", "end", "false", "for", "function", "goto", "if",
    "in", "local", "nil", "not", "or", "repeat", "return", "then", "true", "until", "while",
  ]),
  go: new Set([
    "break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough",
    "false", "for", "func", "go", "goto", "if", "import", "interface", "iota", "map", "nil",
    "package", "range", "return", "select", "struct", "switch", "true", "type", "var",
  ]),
  python: new Set([
    "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del",
    "elif", "else", "except", "False", "finally", "for", "from", "global", "if", "import",
    "in", "is", "lambda", "match", "case", "None", "nonlocal", "not", "or", "pass", "raise",
    "return", "True", "try", "while", "with", "yield",
  ]),
  sh: new Set([
    "case", "do", "done", "elif", "else", "esac", "export", "false", "fi", "for", "function",
    "if", "in", "local", "readonly", "return", "select", "set", "shift", "then", "true",
    "unset", "until", "while",
  ]),
  toml: new Set(["true", "false"]),
  json: new Set(["true", "false", "null"]),
  yaml: new Set(["true", "false", "null", "yes", "no"]),
  fol: new Set([
    "ali", "and", "as", "break", "const", "continue", "def", "else", "enum", "exp", "false",
    "for", "fun", "if", "imp", "impl", "in", "is", "let", "log", "loop", "match", "mod",
    "mut", "nil", "none", "not", "obj", "or", "pkg", "pro", "pub", "rec", "ref", "return",
    "self", "std", "struct", "trait", "true", "typ", "use", "val", "var", "when", "while",
  ]),
};

const BUILTIN_TYPES: Record<string, ReadonlySet<string>> = {
  rust: new Set([
    "bool", "char", "f32", "f64", "i8", "i16", "i32", "i64", "i128", "isize", "str",
    "u8", "u16", "u32", "u64", "u128", "usize", "Self", "String", "Vec", "Option", "Result",
    "Box", "Arc", "Rc", "HashMap", "HashSet", "BTreeMap", "BTreeSet", "Path", "PathBuf",
  ]),
  ts: new Set([
    "any", "bigint", "boolean", "never", "number", "object", "string", "symbol", "unknown",
    "void", "Array", "Map", "Promise", "Readonly", "ReadonlyArray", "ReadonlySet", "Record",
    "Set", "Partial", "Required", "Omit", "Pick", "Error", "RegExp", "Date", "URL",
  ]),
  js: new Set([
    "Array", "BigInt", "Boolean", "Date", "Error", "Map", "Math", "Number", "Object",
    "Promise", "RegExp", "Set", "String", "Symbol", "URL", "JSON",
  ]),
  go: new Set([
    "any", "bool", "byte", "comparable", "complex64", "complex128", "error", "float32",
    "float64", "int", "int8", "int16", "int32", "int64", "rune", "string", "uint", "uint8",
    "uint16", "uint32", "uint64", "uintptr",
  ]),
  python: new Set([
    "bool", "bytes", "bytearray", "complex", "dict", "float", "frozenset", "int", "list",
    "object", "range", "set", "str", "tuple", "type", "Any", "Optional", "Union", "Callable",
  ]),
  fol: new Set([
    "int", "flt", "str", "bol", "chr", "vec", "seq", "map", "set", "opt", "err", "any",
    "non", "i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64", "f32", "f64",
  ]),
};

const SLASH_COMMENT = new Set(["rust", "ts", "js", "go", "fol", "css"]);
const HASH_COMMENT = new Set(["nix", "sh", "python", "toml", "yaml", "fol"]);
const SINGLE_QUOTE_STR = new Set(["ts", "js", "lua", "python", "sh", "toml", "yaml", "css", "html", "fol", "nix"]);
const BACKTICK_STR = new Set(["ts", "js", "go", "sh"]);

function span(cls: string, text: string): string {
  return `<span class="${cls}">${escapeHtml(text)}</span>`;
}

function isIdentStart(ch: string): boolean {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_";
}

function isIdentChar(ch: string): boolean {
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function isPascalCase(word: string): boolean {
  return /^[A-Z][a-zA-Z0-9_]*$/.test(word) && /[a-z]/.test(word);
}

function readQuoted(line: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < line.length) {
    const ch = line[i]!;
    if (ch === "\\" && quote !== "`") {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i++;
  }
  return line.length;
}

function readNumber(line: string, start: number, lang: string): number {
  let i = start;
  if (line[i] === "0" && (line[i + 1] === "x" || line[i + 1] === "X")) {
    i += 2;
    while (i < line.length && /[0-9a-fA-F_]/.test(line[i]!)) i++;
  } else if (line[i] === "0" && (line[i + 1] === "b" || line[i + 1] === "B")) {
    i += 2;
    while (i < line.length && /[01_]/.test(line[i]!)) i++;
  } else if (line[i] === "0" && (line[i + 1] === "o" || line[i + 1] === "O")) {
    i += 2;
    while (i < line.length && /[0-7_]/.test(line[i]!)) i++;
  } else {
    while (i < line.length && /[0-9_]/.test(line[i]!)) i++;
    if (line[i] === "." && i + 1 < line.length && isDigit(line[i + 1]!)) {
      i++;
      while (i < line.length && /[0-9_]/.test(line[i]!)) i++;
    }
    if ((line[i] === "e" || line[i] === "E") && i + 1 < line.length) {
      let j = i + 1;
      if (line[j] === "+" || line[j] === "-") j++;
      if (j < line.length && isDigit(line[j]!)) {
        i = j;
        while (i < line.length && /[0-9_]/.test(line[i]!)) i++;
      }
    }
  }
  if (lang === "rust" && i < line.length && isIdentStart(line[i]!)) {
    const suffixMatch = /^(?:u8|u16|u32|u64|u128|usize|i8|i16|i32|i64|i128|isize|f32|f64)\b/.exec(line.slice(i));
    if (suffixMatch) i += suffixMatch[0].length;
  } else if (lang === "css" && i < line.length) {
    const unitMatch = /^(?:px|rem|em|vh|vw|dvh|dvw|ch|ms|s|deg|fr|%)/.exec(line.slice(i));
    if (unitMatch) i += unitMatch[0].length;
  }
  return i;
}

function highlightHtmlLine(line: string): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (line.startsWith("<!--", i)) {
      const end = line.indexOf("-->", i + 4);
      const stop = end === -1 ? line.length : end + 3;
      out += span("hl-com", line.slice(i, stop));
      i = stop;
      continue;
    }
    if (line[i] === "<") {
      const m = /^<\/?([A-Za-z][A-Za-z0-9:_-]*)/.exec(line.slice(i));
      if (m) {
        const prefixLen = line[i + 1] === "/" ? 2 : 1;
        out += escapeHtml(line.slice(i, i + prefixLen));
        out += span("hl-kw", m[1]!);
        i += m[0].length;
        while (i < line.length && line[i] !== ">") {
          if (line[i] === '"' || line[i] === "'") {
            const end = readQuoted(line, i, line[i]!);
            out += span("hl-str", line.slice(i, end));
            i = end;
            continue;
          }
          const attr = /^([A-Za-z_:][A-Za-z0-9_.:-]*)(?=\s*=)/.exec(line.slice(i));
          if (attr) {
            out += span("hl-attr", attr[1]!);
            i += attr[1]!.length;
            continue;
          }
          out += escapeHtml(line[i]!);
          i++;
        }
        if (i < line.length) {
          out += escapeHtml(line[i]!);
          i++;
        }
        continue;
      }
    }
    out += escapeHtml(line[i]!);
    i++;
  }
  return out;
}

function highlightMarkdownLine(line: string): string {
  if (/^\s*#{1,6}\s/.test(line)) return span("hl-kw", line);
  if (/^\s*```/.test(line)) return span("hl-attr", line);
  if (/^\s*>/.test(line)) return span("hl-com", line);
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (line[i] === "`") {
      const end = line.indexOf("`", i + 1);
      if (end !== -1) {
        out += span("hl-str", line.slice(i, end + 1));
        i = end + 1;
        continue;
      }
    }
    out += escapeHtml(line[i]!);
    i++;
  }
  return out;
}

function highlightJsonLine(line: string): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    const ch = line[i]!;
    if (ch === "/" && line[i + 1] === "/") {
      out += span("hl-com", line.slice(i));
      break;
    }
    if (ch === '"') {
      const end = readQuoted(line, i, '"');
      const rest = line.slice(end).trimStart();
      out += span(rest.startsWith(":") ? "hl-kw" : "hl-str", line.slice(i, end));
      i = end;
      continue;
    }
    if ((ch === "-" && isDigit(line[i + 1] ?? "")) || isDigit(ch)) {
      const numStart = ch === "-" ? i + 1 : i;
      const end = readNumber(line, numStart, "json");
      out += span("hl-num", line.slice(i, end));
      i = end;
      continue;
    }
    if (isIdentStart(ch)) {
      let end = i + 1;
      while (end < line.length && isIdentChar(line[end]!)) end++;
      const word = line.slice(i, end);
      out += KEYWORDS.json!.has(word) ? span("hl-kw", word) : escapeHtml(word);
      i = end;
      continue;
    }
    out += escapeHtml(ch);
    i++;
  }
  return out;
}

function highlightTomlOrYamlLine(line: string, lang: "toml" | "yaml"): string {
  const lead = /^\s*/.exec(line)![0];
  const rest = line.slice(lead.length);
  if (!rest) return escapeHtml(line);
  if (rest.startsWith("#")) return escapeHtml(lead) + span("hl-com", rest);
  if (lang === "toml" && rest.startsWith("[")) {
    const close = rest.indexOf("]");
    if (close !== -1) {
      const secEnd = rest[close + 1] === "]" ? close + 2 : close + 1;
      const tail = rest.slice(secEnd);
      const commentIdx = tail.indexOf("#");
      const after =
        commentIdx === -1
          ? escapeHtml(tail)
          : escapeHtml(tail.slice(0, commentIdx)) + span("hl-com", tail.slice(commentIdx));
      return escapeHtml(lead) + span("hl-attr", rest.slice(0, secEnd)) + after;
    }
  }

  let out = escapeHtml(lead);
  let i = lead.length;
  const keyMatch =
    lang === "toml"
      ? /^([A-Za-z0-9_.-]+)(\s*=)/.exec(rest)
      : /^(-?\s*)([A-Za-z0-9_.-]+)(\s*:)(?=\s|$)/.exec(rest);
  if (keyMatch) {
    if (lang === "toml") {
      out += span("hl-kw", keyMatch[1]!) + escapeHtml(keyMatch[2]!);
      i += keyMatch[0].length;
    } else {
      out += escapeHtml(keyMatch[1]!) + span("hl-kw", keyMatch[2]!) + escapeHtml(keyMatch[3]!);
      i += keyMatch[0].length;
    }
  }

  const kw = KEYWORDS[lang]!;
  while (i < line.length) {
    const ch = line[i]!;
    if (ch === "#") {
      out += span("hl-com", line.slice(i));
      break;
    }
    if (ch === '"' || ch === "'") {
      const end = readQuoted(line, i, ch);
      out += span("hl-str", line.slice(i, end));
      i = end;
      continue;
    }
    if (isDigit(ch) && (i === 0 || !isIdentChar(line[i - 1]!))) {
      const end = readNumber(line, i, lang);
      out += span("hl-num", line.slice(i, end));
      i = end;
      continue;
    }
    if (isIdentStart(ch)) {
      let end = i + 1;
      while (end < line.length && isIdentChar(line[end]!)) end++;
      const word = line.slice(i, end);
      out += kw.has(word) ? span("hl-kw", word) : escapeHtml(word);
      i = end;
      continue;
    }
    out += escapeHtml(ch);
    i++;
  }
  return out;
}

/* Maps a file path, extension, or language tag to a canonical highlighter key. */
export function detectLanguage(pathOrLang: string): string {
  const raw = pathOrLang.trim().toLowerCase();
  if (!raw) return "";
  if (LANG_MAP[raw]) return LANG_MAP[raw]!;
  const base = raw.includes("/") ? raw.slice(raw.lastIndexOf("/") + 1) : raw;
  if (base === "flake.lock") return "json";
  if (base === "cargo.lock") return "toml";
  const dot = base.lastIndexOf(".");
  if (dot >= 0 && dot < base.length - 1) {
    return LANG_MAP[base.slice(dot + 1)] ?? "";
  }
  return "";
}

/* Tokenizes and HTML-escapes a single source line for the given language. */
export function highlightLine(line: string, lang: string): string {
  if (!line) return "";
  const resolved = detectLanguage(lang);
  if (!resolved) return escapeHtml(line);
  if (resolved === "html") return highlightHtmlLine(line);
  if (resolved === "markdown") return highlightMarkdownLine(line);
  if (resolved === "json") return highlightJsonLine(line);
  if (resolved === "toml" || resolved === "yaml") return highlightTomlOrYamlLine(line, resolved);

  const kw = KEYWORDS[resolved];
  const types = BUILTIN_TYPES[resolved];
  let out = "";
  let i = 0;

  while (i < line.length) {
    const ch = line[i]!;
    const next = line[i + 1] ?? "";

    if (SLASH_COMMENT.has(resolved) && ch === "/" && next === "/") {
      out += span("hl-com", line.slice(i));
      break;
    }
    if (SLASH_COMMENT.has(resolved) && ch === "/" && next === "*") {
      const end = line.indexOf("*/", i + 2);
      const stop = end === -1 ? line.length : end + 2;
      out += span("hl-com", line.slice(i, stop));
      i = stop;
      continue;
    }
    if (resolved === "lua" && ch === "-" && next === "-") {
      out += span("hl-com", line.slice(i));
      break;
    }
    if (HASH_COMMENT.has(resolved) && ch === "#") {
      out += span("hl-com", line.slice(i));
      break;
    }
    if (resolved === "rust" && ch === "#" && (next === "[" || (next === "!" && line[i + 2] === "["))) {
      const close = line.indexOf("]", i);
      const stop = close === -1 ? line.length : close + 1;
      out += span("hl-attr", line.slice(i, stop));
      i = stop;
      continue;
    }
    if (ch === "@" && isIdentStart(next) && (resolved === "python" || resolved === "ts" || resolved === "js" || resolved === "css" || resolved === "fol")) {
      let end = i + 2;
      while (end < line.length && (isIdentChar(line[end]!) || (resolved === "css" && line[end] === "-"))) end++;
      out += span("hl-attr", line.slice(i, end));
      i = end;
      continue;
    }
    if (resolved === "sh" && ch === "$") {
      if (next === "{") {
        const close = line.indexOf("}", i + 2);
        const stop = close === -1 ? line.length : close + 1;
        out += span("hl-attr", line.slice(i, stop));
        i = stop;
        continue;
      }
      if (isIdentStart(next) || /[0-9?*@#$-]/.test(next)) {
        let end = i + 2;
        if (isIdentStart(next)) {
          while (end < line.length && isIdentChar(line[end]!)) end++;
        }
        out += span("hl-attr", line.slice(i, end));
        i = end;
        continue;
      }
    }
    if (ch === '"') {
      const end = readQuoted(line, i, '"');
      out += span("hl-str", line.slice(i, end));
      i = end;
      continue;
    }
    if (ch === "`" && BACKTICK_STR.has(resolved)) {
      const end = readQuoted(line, i, "`");
      out += span("hl-str", line.slice(i, end));
      i = end;
      continue;
    }
    if (ch === "'") {
      if (resolved === "rust") {
        const charLit = /^'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]+\}|.)|[^'\\])'/.exec(line.slice(i));
        if (charLit) {
          out += span("hl-str", charLit[0]);
          i += charLit[0].length;
          continue;
        }
        const lifetime = /^'[A-Za-z_][A-Za-z0-9_]*/.exec(line.slice(i));
        if (lifetime) {
          out += span("hl-ty", lifetime[0]);
          i += lifetime[0].length;
          continue;
        }
      } else if (resolved === "go") {
        const runeLit = /^'(?:\\.|[^'\\])'/.exec(line.slice(i));
        if (runeLit) {
          out += span("hl-str", runeLit[0]);
          i += runeLit[0].length;
          continue;
        }
      } else if (SINGLE_QUOTE_STR.has(resolved)) {
        const end = readQuoted(line, i, "'");
        out += span("hl-str", line.slice(i, end));
        i = end;
        continue;
      }
    }
    if (isDigit(ch) && (i === 0 || !isIdentChar(line[i - 1]!))) {
      const end = readNumber(line, i, resolved);
      out += span("hl-num", line.slice(i, end));
      i = end;
      continue;
    }
    if (resolved === "css" && ch === "-" && next === "-") {
      let end = i + 2;
      while (end < line.length && (isIdentChar(line[end]!) || line[end] === "-")) end++;
      out += span("hl-attr", line.slice(i, end));
      i = end;
      continue;
    }
    if (isIdentStart(ch)) {
      let end = i + 1;
      const allowHyphen = resolved === "css" || resolved === "nix";
      while (end < line.length && (isIdentChar(line[end]!) || (allowHyphen && line[end] === "-"))) {
        end++;
      }
      const word = line.slice(i, end);
      if (resolved === "rust" && line[end] === "!" && line[end + 1] !== "=") {
        out += span("hl-attr", `${word}!`);
        i = end + 1;
        continue;
      }
      if (resolved === "css" && line.slice(end).trimStart().startsWith(":") && !line.slice(end).trimStart().startsWith("::")) {
        out += span("hl-kw", word);
        i = end;
        continue;
      }
      if (kw?.has(word)) {
        out += span("hl-kw", word);
      } else if (types?.has(word) || (resolved !== "css" && resolved !== "sh" && isPascalCase(word))) {
        out += span("hl-ty", word);
      } else if (line[end] === "(") {
        out += span("hl-fn", word);
      } else {
        out += escapeHtml(word);
      }
      i = end;
      continue;
    }

    out += escapeHtml(ch);
    i++;
  }

  return out;
}

/* Highlights a multi-line code block line by line. */
export function highlightCode(code: string, langOrPath: string): string {
  const lang = detectLanguage(langOrPath);
  return code
    .replaceAll("\r\n", "\n")
    .split("\n")
    .map((line) => highlightLine(line, lang))
    .join("\n");
}
