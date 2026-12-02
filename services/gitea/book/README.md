The Wiki tab reads the first manifest present on the repository's default branch:

1. `book/book.toml`
2. `docs/docs.toml`
3. `wiki/wiki.toml`

All three use the same `[book]` settings. A standard mdBook `book.toml` works as is. Set `src` relative to the manifest. It defaults to `src` for `book/book.toml` and to the manifest's directory for the other two. In the source directory, `SUMMARY.md` supplies chapter order and nesting. Set `summary` to use a different file, relative to `src`.

```toml
[book]
title = "Project guide"
src = "chapters"
summary = "CONTENTS.md"
```

To put the outline directly in TOML, use `[[book.chapters]]` and `[[book.chapters.children]]` in place of `summary`. Chapter paths are relative to `src`. The first chapter opens by default.

```toml
[book]
title = "Project guide"

[[book.chapters]]
title = "Start here"
path = "intro.md"

[[book.chapters.children]]
title = "Install"
path = "setup/install.md"
```

Books use Gitea's Markdown renderer and require read access to both Code and Wiki. Existing wiki pages can be reached from the sidebar. Repositories without a manifest use the usual Wiki. mdBook preprocessors and output settings are ignored.
