local M = {}

local ns = vim.api.nvim_create_namespace("mdtable")
local group = vim.api.nvim_create_augroup("MdTable", { clear = true })

M.config = {
    enabled = true,
    min_col_width = 3,
    filetypes = {
        markdown = true,
        ["markdown.pandoc"] = true,
        md = true,
        rmd = true,
        qmd = true,
    },
}

-- Highlight definitions compatible with 256-color cterm and gui themes.
local function setup_highlights()
    vim.api.nvim_set_hl(0, "MdTableBorder", { link = "Comment", default = true })
    vim.api.nvim_set_hl(0, "MdTableHeader", { link = "Title", default = true })
    vim.api.nvim_set_hl(0, "MdTableKey", { link = "Identifier", default = true })
end

-- Split a GFM pipe-table row respecting escaped pipes and inline code spans.
local function split_md_row(line)
    local trimmed = vim.trim(line)
    if not trimmed:find("|", 1, true) then
        return nil
    end
    local s = trimmed
    if s:sub(1, 1) == "|" then
        s = s:sub(2)
    end
    if s:sub(-1) == "|" and s:sub(-2, -2) ~= "\\" then
        s = s:sub(1, -2)
    end

    local cells = {}
    local cur = {}
    local in_code = false
    local i = 1
    local len = #s

    while i <= len do
        local ch = s:sub(i, i)
        if ch == "\\" and i < len and s:sub(i + 1, i + 1) == "|" then
            cur[#cur + 1] = "|"
            i = i + 2
        elseif ch == "`" then
            in_code = not in_code
            cur[#cur + 1] = ch
            i = i + 1
        elseif ch == "|" and not in_code then
            cells[#cells + 1] = vim.trim(table.concat(cur))
            cur = {}
            i = i + 1
        else
            cur[#cur + 1] = ch
            i = i + 1
        end
    end
    cells[#cells + 1] = vim.trim(table.concat(cur))
    return cells
end

-- Parse a GFM delimiter row and return column alignments, or nil if invalid.
local function parse_delimiter(line)
    local cells = split_md_row(line)
    if not cells or #cells == 0 then
        return nil
    end
    if #cells == 1 and not vim.trim(line):match("^|.*|$") then
        return nil
    end

    local aligns = {}
    for _, cell in ipairs(cells) do
        if not cell:match("^:?%-+:?$") then
            return nil
        end
        local left = cell:sub(1, 1) == ":"
        local right = cell:sub(-1) == ":"
        if left and right then
            aligns[#aligns + 1] = "center"
        elseif right then
            aligns[#aligns + 1] = "right"
        else
            aligns[#aligns + 1] = "left"
        end
    end
    return aligns
end

-- Strip inline markdown markers for clean display inside wrapped cells.
local function clean_inline(text)
    local out = text
    out = out:gsub("!%[([^%]]*)%]%([^%)]*%)", "%1")
    out = out:gsub("%[([^%]]+)%]%([^%)]*%)", "%1")
    out = out:gsub("`([^`]+)`", "%1")
    out = out:gsub("%*%*([^%*]+)%*%*", "%1")
    out = out:gsub("__([^_]+)__", "%1")
    out = out:gsub("~~([^~]+)~~", "%1")
    out = out:gsub("<br%s*/?>", "\n")
    return out
end

-- Locate all GFM pipe tables outside fenced code blocks.
local function find_tables(lines)
    local tables = {}
    local in_fence = false
    local fence_char = nil
    local i = 1
    local n = #lines

    while i <= n do
        local line = lines[i]
        local fc = line:match("^%s*([`~])%1%1")
        if fc then
            if not in_fence then
                in_fence = true
                fence_char = fc
            elseif fc == fence_char then
                in_fence = false
                fence_char = nil
            end
            i = i + 1
        elseif not in_fence and i < n then
            local aligns = parse_delimiter(lines[i + 1])
            local header = aligns and split_md_row(line) or nil
            if aligns and header and #header == #aligns then
                local indent = line:match("^(%s*)") or ""
                local rows = { header }
                local j = i + 2
                while j <= n do
                    local row_line = lines[j]
                    if row_line:match("^%s*$") or row_line:match("^%s*([`~])%1%1") or row_line:match("^%s*#") then
                        break
                    end
                    local cells = split_md_row(row_line)
                    if not cells then
                        break
                    end
                    while #cells < #aligns do
                        cells[#cells + 1] = ""
                    end
                    while #cells > #aligns do
                        table.remove(cells)
                    end
                    rows[#rows + 1] = cells
                    j = j + 1
                end

                local clean_rows = {}
                for r_idx, row in ipairs(rows) do
                    local cr = {}
                    for c = 1, #aligns do
                        cr[c] = clean_inline(row[c] or "")
                    end
                    clean_rows[r_idx] = cr
                end

                tables[#tables + 1] = {
                    start_line = i,
                    delim_line = i + 1,
                    end_line = j - 1,
                    indent = indent,
                    aligns = aligns,
                    rows = clean_rows,
                }
                i = j
            else
                i = i + 1
            end
        else
            i = i + 1
        end
    end

    return tables
end

-- Slice a UTF-8 string into chunks fitting max_w display columns.
local function break_word(word, max_w)
    local parts = {}
    local nchars = vim.fn.strchars(word)
    local pos = 0

    while pos < nchars do
        local chunk = {}
        local w = 0
        while pos < nchars do
            local ch = vim.fn.strcharpart(word, pos, 1)
            local cw = vim.fn.strdisplaywidth(ch)
            if w > 0 and w + cw > max_w then
                break
            end
            chunk[#chunk + 1] = ch
            w = w + cw
            pos = pos + 1
            if w >= max_w then
                break
            end
        end
        parts[#parts + 1] = table.concat(chunk)
    end

    return parts
end

-- Word-wrap a cell value to fit within max_w display columns.
local function wrap_cell(text, max_w)
    if text == "" then
        return { "" }
    end

    local out = {}
    for _, para in ipairs(vim.split(text, "\n", { plain = true })) do
        if para == "" then
            out[#out + 1] = ""
        else
            local cur = ""
            local cur_w = 0
            for word in para:gmatch("%S+") do
                local ww = vim.fn.strdisplaywidth(word)
                if cur_w == 0 then
                    if ww <= max_w then
                        cur = word
                        cur_w = ww
                    else
                        local pieces = break_word(word, max_w)
                        for pi = 1, #pieces - 1 do
                            out[#out + 1] = pieces[pi]
                        end
                        cur = pieces[#pieces]
                        cur_w = vim.fn.strdisplaywidth(cur)
                    end
                elseif cur_w + 1 + ww <= max_w then
                    cur = cur .. " " .. word
                    cur_w = cur_w + 1 + ww
                else
                    out[#out + 1] = cur
                    if ww <= max_w then
                        cur = word
                        cur_w = ww
                    else
                        local pieces = break_word(word, max_w)
                        for pi = 1, #pieces - 1 do
                            out[#out + 1] = pieces[pi]
                        end
                        cur = pieces[#pieces]
                        cur_w = vim.fn.strdisplaywidth(cur)
                    end
                end
            end
            out[#out + 1] = cur
        end
    end

    return out
end

-- Distribute viewport width across columns via water-filling.
local function compute_widths(rows, ncols, avail)
    local natural = {}
    for c = 1, ncols do
        natural[c] = 1
    end
    for _, r in ipairs(rows) do
        for c = 1, ncols do
            for _, seg in ipairs(vim.split(r[c], "\n", { plain = true })) do
                local w = vim.fn.strdisplaywidth(seg)
                if w > natural[c] then
                    natural[c] = w
                end
            end
        end
    end

    local total_nat = 0
    for c = 1, ncols do
        total_nat = total_nat + natural[c]
    end
    if total_nat <= avail then
        return natural
    end

    local widths = {}
    local active = {}
    for c = 1, ncols do
        widths[c] = 0
        active[#active + 1] = c
    end

    local remaining = avail
    while remaining > 0 and #active > 0 do
        local share = math.floor(remaining / #active)
        if share == 0 then
            table.sort(active, function(a, b)
                return (natural[a] - widths[a]) > (natural[b] - widths[b])
            end)
            for _, c in ipairs(active) do
                if remaining <= 0 then
                    break
                end
                widths[c] = widths[c] + 1
                remaining = remaining - 1
            end
            break
        end

        local next_active = {}
        for _, c in ipairs(active) do
            local need = natural[c] - widths[c]
            if need <= share then
                widths[c] = widths[c] + need
                remaining = remaining - need
            else
                widths[c] = widths[c] + share
                remaining = remaining - share
                next_active[#next_active + 1] = c
            end
        end
        active = next_active
    end

    for c = 1, ncols do
        if widths[c] < M.config.min_col_width then
            widths[c] = M.config.min_col_width
        end
    end
    return widths
end

local function pad_aligned(text, width, align)
    local w = vim.fn.strdisplaywidth(text)
    if w >= width then
        return text
    end
    local gap = width - w
    if align == "right" then
        return string.rep(" ", gap) .. text
    elseif align == "center" then
        local left = math.floor(gap / 2)
        return string.rep(" ", left) .. text .. string.rep(" ", gap - left)
    end
    return text .. string.rep(" ", gap)
end

local function border_chunks(indent, widths, left, mid, right, fill)
    local parts = { indent, left }
    for i, w in ipairs(widths) do
        parts[#parts + 1] = string.rep(fill, w + 2)
        parts[#parts + 1] = (i < #widths) and mid or right
    end
    return { { table.concat(parts), "MdTableBorder" } }
end

local function row_subline_chunks(indent, wrapped, sub, widths, aligns, is_header)
    local chunks = {}
    if indent ~= "" then
        chunks[#chunks + 1] = { indent, "Normal" }
    end
    chunks[#chunks + 1] = { "│", "MdTableBorder" }

    for c = 1, #widths do
        local cell_str = " " .. pad_aligned(wrapped[c][sub] or "", widths[c], aligns[c]) .. " "
        local hl = is_header and "MdTableHeader" or (c == 1 and "MdTableKey" or "Normal")
        chunks[#chunks + 1] = { cell_str, hl }
        chunks[#chunks + 1] = { "│", "MdTableBorder" }
    end
    return chunks
end

local function window_usable_width(win)
    local info = vim.fn.getwininfo(win)[1]
    local textoff = info and info.textoff or 0
    return math.max(24, vim.api.nvim_win_get_width(win) - textoff - 2)
end

local function is_md_buf(buf)
    if not vim.api.nvim_buf_is_valid(buf) or vim.bo[buf].buftype ~= "" then
        return false
    end
    return M.config.filetypes[vim.bo[buf].filetype] == true
end

-- Render all GFM tables in buf as viewport-fitted wrapped box tables.
function M.render(buf, win)
    buf = buf or vim.api.nvim_get_current_buf()
    if not is_md_buf(buf) then
        return
    end
    if not win or not vim.api.nvim_win_is_valid(win) or vim.api.nvim_win_get_buf(win) ~= buf then
        local found = vim.fn.bufwinid(buf)
        if found == -1 then
            return
        end
        win = found
    end

    if vim.b[buf].mdtable_enabled == false or not M.config.enabled then
        vim.api.nvim_buf_clear_namespace(buf, ns, 0, -1)
        vim.b[buf].mdtable_state = nil
        return
    end

    if vim.wo[win].conceallevel < 2 then
        vim.wo[win].conceallevel = 3
    end
    if not vim.wo[win].concealcursor:find("n", 1, true) then
        vim.wo[win].concealcursor = "nvc"
    end
    if vim.wo[win].wrap then
        vim.wo[win].wrap = false
    end

    local mode = vim.api.nvim_get_mode().mode
    local editing = mode:sub(1, 1) == "i" or mode:sub(1, 1) == "R"
    local cur_line = vim.api.nvim_win_get_cursor(win)[1]
    local usable_w = window_usable_width(win)
    local tick = vim.api.nvim_buf_get_changedtick(buf)

    local lines = vim.api.nvim_buf_get_lines(buf, 0, -1, false)
    local tables = find_tables(lines)

    local edit_tbl = 0
    if editing then
        for idx, tbl in ipairs(tables) do
            if cur_line >= tbl.start_line and cur_line <= tbl.end_line then
                edit_tbl = idx
                break
            end
        end
    end

    local state_key = table.concat({ tick, usable_w, edit_tbl }, ":")
    if vim.b[buf].mdtable_state == state_key then
        return
    end
    vim.b[buf].mdtable_state = state_key

    vim.api.nvim_buf_clear_namespace(buf, ns, 0, -1)

    for idx, tbl in ipairs(tables) do
        if idx == edit_tbl then
            goto continue
        end

        local ncols = #tbl.aligns
        local indent_w = vim.fn.strdisplaywidth(tbl.indent)
        local chrome = indent_w + 3 * ncols + 1
        local avail = math.max(ncols * M.config.min_col_width, usable_w - chrome)
        local widths = compute_widths(tbl.rows, ncols, avail)

        local top = border_chunks(tbl.indent, widths, "┌", "┬", "┐", "─")
        local head_sep = border_chunks(tbl.indent, widths, "╞", "╪", "╡", "═")
        local row_sep = border_chunks(tbl.indent, widths, "├", "┼", "┤", "─")
        local bottom = border_chunks(tbl.indent, widths, "└", "┴", "┘", "─")

        local nrows = #tbl.rows
        for r_idx, row in ipairs(tbl.rows) do
            local buf_line = (r_idx == 1) and tbl.start_line or (tbl.start_line + r_idx)
            local l0 = buf_line - 1
            local raw_len = #(lines[buf_line] or "")

            local wrapped = {}
            local height = 1
            for c = 1, ncols do
                wrapped[c] = wrap_cell(row[c], widths[c])
                if #wrapped[c] > height then
                    height = #wrapped[c]
                end
            end

            local first_chunks = row_subline_chunks(tbl.indent, wrapped, 1, widths, tbl.aligns, r_idx == 1)
            local extra_lines = {}
            for sub = 2, height do
                extra_lines[#extra_lines + 1] = row_subline_chunks(tbl.indent, wrapped, sub, widths, tbl.aligns, r_idx == 1)
            end

            if r_idx == 1 then
                vim.api.nvim_buf_set_extmark(buf, ns, l0, 0, {
                    virt_lines = { top },
                    virt_lines_above = true,
                    priority = 200,
                })
            elseif r_idx < nrows then
                extra_lines[#extra_lines + 1] = row_sep
            else
                extra_lines[#extra_lines + 1] = bottom
            end

            local mark_opts = {
                end_col = raw_len,
                conceal = "",
                virt_text = first_chunks,
                virt_text_pos = "overlay",
                hl_mode = "combine",
                priority = 200,
            }
            if #extra_lines > 0 then
                mark_opts.virt_lines = extra_lines
                mark_opts.virt_lines_above = false
            end
            vim.api.nvim_buf_set_extmark(buf, ns, l0, 0, mark_opts)
        end

        local delim_len = #(lines[tbl.delim_line] or "")
        vim.api.nvim_buf_set_extmark(buf, ns, tbl.delim_line - 1, 0, {
            end_col = delim_len,
            conceal = "",
            virt_text = (nrows > 1) and head_sep or bottom,
            virt_text_pos = "overlay",
            hl_mode = "combine",
            priority = 200,
        })

        ::continue::
    end
end

function M.toggle(buf)
    buf = buf or vim.api.nvim_get_current_buf()
    if vim.b[buf].mdtable_enabled == false then
        vim.b[buf].mdtable_enabled = true
    else
        vim.b[buf].mdtable_enabled = false
    end
    vim.b[buf].mdtable_state = nil
    M.render(buf, vim.api.nvim_get_current_win())
end

local function configure_md_win(win)
    if not vim.api.nvim_win_is_valid(win) then
        return
    end
    vim.wo[win].conceallevel = 3
    vim.wo[win].concealcursor = "nvc"
    vim.wo[win].wrap = false
end

local function render_all_visible()
    for _, win in ipairs(vim.api.nvim_list_wins()) do
        if vim.api.nvim_win_is_valid(win) then
            local buf = vim.api.nvim_win_get_buf(win)
            if is_md_buf(buf) then
                configure_md_win(win)
                M.render(buf, win)
            end
        end
    end
end

local function attach_buf(buf)
    if not is_md_buf(buf) then
        return
    end
    vim.keymap.set("n", "<leader>t", function() M.toggle(buf) end, {
        buffer = buf,
        silent = true,
        desc = "Toggle wrapped Markdown tables",
    })
    local win = vim.fn.bufwinid(buf)
    if win ~= -1 then
        configure_md_win(win)
        M.render(buf, win)
    end
    vim.schedule(function()
        if not vim.api.nvim_buf_is_valid(buf) then
            return
        end
        local w = vim.fn.bufwinid(buf)
        if w ~= -1 then
            configure_md_win(w)
            M.render(buf, w)
        end
    end)
end

function M.setup(opts)
    M.config = vim.tbl_extend("force", M.config, opts or {})
    setup_highlights()

    vim.api.nvim_create_user_command("MdTable", function()
        M.toggle()
    end, { desc = "Toggle wrapped Markdown tables" })

    vim.api.nvim_create_autocmd("ColorScheme", {
        group = group,
        callback = setup_highlights,
    })

    vim.api.nvim_create_autocmd({ "FileType", "BufWinEnter", "BufEnter" }, {
        group = group,
        callback = function(ev)
            attach_buf(ev.buf)
        end,
    })

    vim.api.nvim_create_autocmd({ "VimEnter", "UIEnter", "VimResized", "WinResized" }, {
        group = group,
        callback = function()
            render_all_visible()
            vim.schedule(render_all_visible)
        end,
    })

    vim.api.nvim_create_autocmd({ "TextChanged", "InsertLeave", "InsertEnter", "ModeChanged", "WinEnter" }, {
        group = group,
        callback = function(ev)
            if is_md_buf(ev.buf) then
                M.render(ev.buf)
            end
        end,
    })

    render_all_visible()
end

M.setup()

return M
