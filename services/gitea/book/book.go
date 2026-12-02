// SPDX-License-Identifier: MIT

package repo

import (
	"bytes"
	"fmt"
	"html/template"
	"net/http"
	"net/url"
	"path"
	"strings"

	"gitea.dev/models/renderhelper"
	"gitea.dev/models/unit"
	"gitea.dev/modules/charset"
	"gitea.dev/modules/git"
	"gitea.dev/modules/htmlutil"
	"gitea.dev/modules/markup"
	"gitea.dev/modules/markup/markdown"
	"gitea.dev/modules/util"
	"gitea.dev/services/context"

	"github.com/pelletier/go-toml/v2"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/text"
)

const (
	bookManifestLimit = 64 * 1024
	bookSummaryLimit  = 256 * 1024
	bookPageLimit     = 5 * 1024 * 1024
	bookMaxItems      = 1024
	bookMaxDepth      = 20
)

var repositoryBookManifests = []struct{ file, source string }{
	{"book/book.toml", "src"},
	{"docs/docs.toml", "."},
	{"wiki/wiki.toml", "."},
}

type repositoryBookConfig struct {
	Title    string               `toml:"title"`
	Source   string               `toml:"src"`
	Summary  string               `toml:"summary"`
	Chapters []repositoryBookItem `toml:"chapters"`
}

type repositoryBookItem struct {
	Title    string               `toml:"title"`
	Path     string               `toml:"path"`
	Children []repositoryBookItem `toml:"children"`
	Divider  bool                 `toml:"-"`
	URL      string               `toml:"-"`
	Current  bool                 `toml:"-"`
	Open     bool                 `toml:"-"`
}

type repositoryBookView struct {
	Title string
	Items []repositoryBookItem
	Page  *repositoryBookItem
	Prev  *repositoryBookItem
	Next  *repositoryBookItem
	HTML  template.HTML
}

func readRepositoryBookFile(ctx *context.Context, commit *git.Commit, name string, limit int) ([]byte, bool, error) {
	repo := ctx.Repo.GitRepo
	entry, err := commit.GetTreeEntryByPath(ctx, repo, name)
	if git.IsErrNotExist(err) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	if !entry.IsRegular() {
		return nil, true, fmt.Errorf("%s must be a regular file", name)
	}
	reader, err := entry.Blob(repo).DataAsync(ctx)
	if err != nil {
		return nil, true, err
	}
	defer reader.Close()
	data, err := util.ReadWithLimit(reader, limit+1)
	if len(data) > limit {
		return nil, true, fmt.Errorf("%s exceeds the %d byte limit", name, limit)
	}
	return data, true, err
}

func safeBookRelative(name string) bool {
	clean := path.Clean(name)
	return !path.IsAbs(name) && clean != ".." && !strings.HasPrefix(clean, "../") && !strings.ContainsAny(name, "\\\x00")
}

func bookMarkdownPath(name string) (string, bool) {
	parsed, err := url.Parse(name)
	if err != nil || parsed.Scheme != "" || parsed.Host != "" || parsed.RawQuery != "" || parsed.Fragment != "" || !safeBookRelative(parsed.Path) {
		return "", false
	}
	clean := path.Clean(parsed.Path)
	switch strings.ToLower(path.Ext(clean)) {
	case ".md", ".markdown":
		return clean, true
	}
	return "", false
}

func bookSummaryLink(node ast.Node, input []byte) *repositoryBookItem {
	link, ok := node.FirstChild().(*ast.Link)
	if !ok {
		return nil
	}
	return &repositoryBookItem{Title: string(link.Text(input)), Path: string(link.Destination)}
}

func bookSummaryList(list *ast.List, input []byte, depth int) []repositoryBookItem {
	var items []repositoryBookItem
	if depth >= bookMaxDepth {
		return items
	}
	for node := list.FirstChild(); node != nil; node = node.NextSibling() {
		if node.FirstChild() == nil {
			continue
		}
		item := bookSummaryLink(node.FirstChild(), input)
		if item == nil {
			continue
		}
		for child := node.FirstChild().NextSibling(); child != nil; child = child.NextSibling() {
			if sublist, ok := child.(*ast.List); ok {
				item.Children = append(item.Children, bookSummaryList(sublist, input, depth+1)...)
			}
		}
		items = append(items, *item)
	}
	return items
}

func bookSummaryItems(input []byte) []repositoryBookItem {
	var items []repositoryBookItem
	section := -1
	appendItems := func(children ...repositoryBookItem) {
		if section < 0 {
			items = append(items, children...)
		} else {
			items[section].Children = append(items[section].Children, children...)
		}
	}
	doc := goldmark.DefaultParser().Parse(text.NewReader(input))
	for node := doc.FirstChild(); node != nil; node = node.NextSibling() {
		switch item := node.(type) {
		case *ast.Heading:
			title := strings.TrimSpace(string(item.Text(input)))
			if item.Level == 1 && !strings.EqualFold(title, "summary") {
				items = append(items, repositoryBookItem{Title: title})
				section = len(items) - 1
			}
		case *ast.List:
			appendItems(bookSummaryList(item, input, 0)...)
		case *ast.Paragraph:
			if link := bookSummaryLink(item, input); link != nil {
				appendItems(*link)
			}
		case *ast.ThematicBreak:
			appendItems(repositoryBookItem{Divider: true})
		}
	}
	return items
}

type repositoryBookIndex struct {
	base    string
	root    string
	order   []*repositoryBookItem
	byPath  map[string]*repositoryBookItem
	visited int
}

func (index *repositoryBookIndex) add(items []repositoryBookItem, from string, depth int) error {
	if depth > bookMaxDepth {
		return fmt.Errorf("chapter nesting exceeds %d levels", bookMaxDepth)
	}
	for i := range items {
		item := &items[i]
		index.visited++
		if index.visited > bookMaxItems {
			return fmt.Errorf("chapter list exceeds %d entries", bookMaxItems)
		}
		if item.Path != "" {
			file, ok := bookMarkdownPath(item.Path)
			if !ok {
				return fmt.Errorf("invalid Markdown chapter path %q", item.Path)
			}
			item.Path = path.Join(from, file)
			if _, exists := index.byPath[item.Path]; !exists {
				index.byPath[item.Path] = item
				index.order = append(index.order, item)
			}
			item.URL = index.base + "?chapter=" + url.QueryEscape(strings.TrimPrefix(item.Path, index.root+"/"))
		}
		if len(item.Children) > 0 {
			if err := index.add(item.Children, from, depth+1); err != nil {
				return err
			}
		}
	}
	return nil
}

func markBookChapter(items []repositoryBookItem, current string) bool {
	active := false
	for i := range items {
		item := &items[i]
		item.Current = item.Path == current
		item.Open = markBookChapter(item.Children, current) || item.Current
		active = active || item.Open
	}
	return active
}

type repositoryBookLinks struct {
	markup.RenderHelper
	current string
	pages   map[string]*repositoryBookItem
}

func (links repositoryBookLinks) ResolveLink(link, preferType string) string {
	kind, target := markup.ParseRenderedLink(link, preferType)
	if kind == markup.LinkTypeDefault {
		parsed, err := url.Parse(target)
		if err == nil && parsed.Scheme == "" && parsed.Host == "" && parsed.Path != "" && !path.IsAbs(parsed.Path) {
			if item := links.pages[path.Join(path.Dir(links.current), parsed.Path)]; item != nil {
				if parsed.Fragment != "" {
					return item.URL + "#" + parsed.EscapedFragment()
				}
				return item.URL
			}
		}
	}
	return links.RenderHelper.ResolveLink(link, preferType)
}

func loadBookChapters(ctx *context.Context, commit *git.Commit, manifest, root string, config repositoryBookConfig) ([]repositoryBookItem, string, error) {
	if config.Chapters != nil {
		return config.Chapters, root, nil
	}
	if config.Summary == "" {
		config.Summary = "SUMMARY.md"
	}
	if !safeBookRelative(config.Summary) {
		return nil, "", fmt.Errorf("%s: invalid summary path", manifest)
	}
	summary := path.Join(root, config.Summary)
	data, found, err := readRepositoryBookFile(ctx, commit, summary, bookSummaryLimit)
	if err != nil {
		return nil, "", err
	}
	if !found {
		return nil, "", fmt.Errorf("%s: missing %s", manifest, summary)
	}
	return bookSummaryItems(data), path.Dir(summary), nil
}

func renderRepositoryBook(ctx *context.Context) bool {
	repo := ctx.Repo.Repository
	if ctx.PathParamRaw("*") != "" || ctx.FormString("action") != "" || ctx.FormString("view") == "pages" ||
		!ctx.Repo.Permission.CanRead(unit.TypeCode) || repo.IsEmpty || ctx.Repo.GitRepo == nil {
		return false
	}
	commit, err := ctx.Repo.GitRepo.GetBranchCommit(ctx, repo.DefaultBranch)
	if git.IsErrNotExist(err) {
		return false
	}
	if err != nil {
		ctx.ServerError("GetBranchCommit", err)
		return true
	}
	for _, option := range repositoryBookManifests {
		data, found, err := readRepositoryBookFile(ctx, commit, option.file, bookManifestLimit)
		if err != nil {
			showRepositoryBookError(ctx, err)
			return true
		}
		if found {
			showRepositoryBook(ctx, commit, option.file, option.source, data)
			return true
		}
	}
	return false
}

func showRepositoryBookError(ctx *context.Context, err error) {
	ctx.Data["Title"] = ctx.Tr("repo.wiki")
	ctx.Data["BookError"] = err.Error()
	ctx.HTML(http.StatusUnprocessableEntity, "repo/wiki/book")
}

func showRepositoryBook(ctx *context.Context, commit *git.Commit, manifest, defaultSource string, data []byte) {
	config := struct {
		Book repositoryBookConfig `toml:"book"`
	}{Book: repositoryBookConfig{Source: defaultSource}}
	if err := toml.Unmarshal(data, &config); err != nil {
		showRepositoryBookError(ctx, fmt.Errorf("%s: %w", manifest, err))
		return
	}
	if !safeBookRelative(config.Book.Source) {
		showRepositoryBookError(ctx, fmt.Errorf("%s: invalid source directory", manifest))
		return
	}
	root := path.Join(path.Dir(manifest), config.Book.Source)
	items, from, err := loadBookChapters(ctx, commit, manifest, root, config.Book)
	if err != nil {
		showRepositoryBookError(ctx, err)
		return
	}
	index := repositoryBookIndex{base: ctx.Repo.RepoLink + "/wiki", root: root, byPath: make(map[string]*repositoryBookItem)}
	if err := index.add(items, from, 0); err != nil {
		showRepositoryBookError(ctx, err)
		return
	}
	if len(index.order) == 0 {
		showRepositoryBookError(ctx, fmt.Errorf("%s: no Markdown chapters", manifest))
		return
	}
	page := index.order[0]
	if selected := ctx.FormString("chapter"); selected != "" {
		if !safeBookRelative(selected) {
			ctx.NotFound(nil)
			return
		}
		page = index.byPath[path.Join(root, selected)]
		if page == nil {
			ctx.NotFound(nil)
			return
		}
	}
	pageData, found, err := readRepositoryBookFile(ctx, commit, page.Path, bookPageLimit)
	if err != nil {
		showRepositoryBookError(ctx, err)
		return
	}
	if !found {
		showRepositoryBookError(ctx, fmt.Errorf("chapter file %s is missing", page.Path))
		return
	}
	render := renderhelper.NewRenderContextRepoFile(ctx, ctx.Repo.Repository, renderhelper.RepoFileOptions{
		CurrentRefSubURL: "commit/" + commit.ID.String(),
		CurrentTreePath:  path.Dir(page.Path),
	}).WithRelativePath(page.Path)
	render.WithHelper(repositoryBookLinks{RenderHelper: render.RenderHelper, current: page.Path, pages: index.byPath})
	var rendered bytes.Buffer
	if err := markdown.Render(render, bytes.NewReader(pageData), &rendered); err != nil {
		ctx.ServerError("RenderBookChapter", err)
		return
	}
	var escaped htmlutil.HTMLBuilder
	escapeStatus, _ := charset.EscapeControlReader(&rendered, &escaped, ctx.Locale, charset.EscapeOptionsForView())
	view := repositoryBookView{Title: config.Book.Title, Items: items, Page: page, HTML: escaped.HTMLString()}
	if view.Title == "" {
		view.Title = ctx.Repo.Repository.Name
	}
	for i, item := range index.order {
		if item == page {
			if i > 0 {
				view.Prev = index.order[i-1]
			}
			if i+1 < len(index.order) {
				view.Next = index.order[i+1]
			}
			break
		}
	}
	markBookChapter(items, page.Path)
	ctx.Data["Title"] = page.Title + " · " + view.Title
	ctx.Data["Book"] = view
	ctx.Data["EscapeStatus"] = escapeStatus
	ctx.HTML(http.StatusOK, "repo/wiki/book")
}
