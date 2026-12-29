local M = {}

local ns = vim.api.nvim_create_namespace("csvtable")
local group = vim.api.nvim_create_augroup("CsvTable", { clear = true })

M.config = {
    auto = true,
    max_auto_lines = 5000,
    min_col_width = 3,
}

-- Highlight definitions compatible with 256-color cterm and gui themes.
local function setup_highlights()
    vim.api.nvim_set_hl(0, "CsvTableBorder", { link = "Comment", default = true })
    vim.api.nvim_set_hl(0, "CsvTableHeader", { link = "Title", default = true })
    vim.api.nvim_set_hl(0, "CsvTableKey", { link = "Identifier", default = true })
end

-- RFC 4180 parser returning rows and source 1-based line numbers.
local function parse_csv(lines, sep)
    local rows = {}
    local row_src = {}
    local row = {}
    local field = {}
    local in_quotes = false
    local start_lnum = 1

    for lnum, raw in ipairs(lines) do
        local line = raw:gsub("\r$", "")
        local i = 1
        local len = #line

        if not in_quotes then
            start_lnum = lnum
            if line == "" then
                goto continue
            end
        else
            field[#field + 1] = "\n"
        end

        while i <= len do
            local ch = line:sub(i, i)
            if in_quotes then
                if ch == '"' then
                    if i < len and line:sub(i + 1, i + 1) == '"' then
                        field[#field + 1] = '"'
                        i = i + 2
                    else
                        in_quotes = false
                        i = i + 1
                    end
                else
                    field[#field + 1] = ch
                    i = i + 1
                end
            else
                if ch == '"' and #field == 0 then
                    in_quotes = true
                    i = i + 1
                elseif ch == sep then
                    row[#row + 1] = table.concat(field)
                    field = {}
                    i = i + 1
                else
                    field[#field + 1] = ch
                    i = i + 1
                end
            end
        end

        if not in_quotes then
            row[#row + 1] = table.concat(field)
            field = {}
            rows[#rows + 1] = row
            row_src[#row_src + 1] = start_lnum
            row = {}
        end
        ::continue::
    end

    if #row > 0 or #field > 0 then
        row[#row + 1] = table.concat(field)
        rows[#rows + 1] = row
        row_src[#row_src + 1] = start_lnum
    end

    local ncols = 0
    for _, r in ipairs(rows) do
        if #r > ncols then
            ncols = #r
        end
    end
    for _, r in ipairs(rows) do
        for c = #r + 1, ncols do
            r[c] = ""
        end
    end

    return rows, row_src, ncols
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

local function border_line(widths, left, mid, right, fill)
    local parts = { left }
    for i, w in ipairs(widths) do
        parts[#parts + 1] = string.rep(fill, w + 2)
        parts[#parts + 1] = (i < #widths) and mid or right
    end
    return table.concat(parts)
end

local function pad_cell(text, width)
    local w = vim.fn.strdisplaywidth(text)
    if w >= width then
        return text
    end
    return text .. string.rep(" ", width - w)
end

-- Build wrapped box-drawn lines, line-to-row map, and highlight spans.
local function render_table(rows, row_src, ncols, usable_w)
    local chrome = 3 * ncols + 1
    local avail = math.max(ncols * M.config.min_col_width, usable_w - chrome)
    local widths = compute_widths(rows, ncols, avail)

    local out = {}
    local line_to_src = {}
    local row_starts = {}
    local hls = {}

    local top = border_line(widths, "┌", "┬", "┐", "─")
    local head_sep = border_line(widths, "╞", "╪", "╡", "═")
    local row_sep = border_line(widths, "├", "┼", "┤", "─")
    local bottom = border_line(widths, "└", "┴", "┘", "─")

    out[#out + 1] = top
    line_to_src[#out] = row_src[1] or 1
    hls[#hls + 1] = { #out - 1, 0, #top, "CsvTableBorder" }

    for r_idx, row in ipairs(rows) do
        local wrapped = {}
        local height = 1
        for c = 1, ncols do
            wrapped[c] = wrap_cell(row[c], widths[c])
            if #wrapped[c] > height then
                height = #wrapped[c]
            end
        end

        row_starts[#row_starts + 1] = #out + 1

        for sub = 1, height do
            local parts = { "│" }
            local col_offsets = {}
            local byte_pos = #"│"

            for c = 1, ncols do
                local cell_str = " " .. pad_cell(wrapped[c][sub] or "", widths[c]) .. " "
                local cell_start = byte_pos
                local cell_end = cell_start + #cell_str
                col_offsets[c] = { cell_start, cell_end }
                parts[#parts + 1] = cell_str
                parts[#parts + 1] = "│"
                byte_pos = cell_end + #"│"
            end

            local line_str = table.concat(parts)
            out[#out + 1] = line_str
            line_to_src[#out] = row_src[r_idx]
            local l0 = #out - 1

            hls[#hls + 1] = { l0, 0, #"│", "CsvTableBorder" }
            for c = 1, ncols do
                local cs, ce = col_offsets[c][1], col_offsets[c][2]
                if r_idx == 1 then
                    hls[#hls + 1] = { l0, cs, ce, "CsvTableHeader" }
                elseif c == 1 then
                    hls[#hls + 1] = { l0, cs, ce, "CsvTableKey" }
                end
                hls[#hls + 1] = { l0, ce, ce + #"│", "CsvTableBorder" }
            end
        end

        if r_idx == 1 and #rows > 1 then
            out[#out + 1] = head_sep
            line_to_src[#out] = row_src[1]
            hls[#hls + 1] = { #out - 1, 0, #head_sep, "CsvTableBorder" }
        elseif r_idx < #rows then
            out[#out + 1] = row_sep
            line_to_src[#out] = row_src[r_idx]
            hls[#hls + 1] = { #out - 1, 0, #row_sep, "CsvTableBorder" }
        end
    end

    out[#out + 1] = bottom
    line_to_src[#out] = row_src[#rows] or 1
    hls[#hls + 1] = { #out - 1, 0, #bottom, "CsvTableBorder" }

    return out, line_to_src, row_starts, hls
end

local function window_usable_width(win)
    local info = vim.fn.getwininfo(win)[1]
    local textoff = info and info.textoff or 0
    return math.max(20, vim.api.nvim_win_get_width(win) - textoff - 1)
end

local function detect_sep(buf)
    local name = vim.api.nvim_buf_get_name(buf)
    if name:lower():match("%.tsv$") or vim.bo[buf].filetype == "tsv" then
        return "\t"
    end
    return ","
end

local function fill_view_buf(view_buf, src_buf, win)
    if not vim.api.nvim_buf_is_valid(src_buf) or not vim.api.nvim_buf_is_valid(view_buf) then
        return
    end
    local lines = vim.api.nvim_buf_get_lines(src_buf, 0, -1, false)
    local rows, row_src, ncols = parse_csv(lines, detect_sep(src_buf))
    if ncols == 0 then
        return
    end

    local usable_w = window_usable_width(win)
    local out, line_to_src, row_starts, hls = render_table(rows, row_src, ncols, usable_w)

    vim.bo[view_buf].modifiable = true
    vim.api.nvim_buf_set_lines(view_buf, 0, -1, false, out)
    vim.bo[view_buf].modifiable = false

    vim.api.nvim_buf_clear_namespace(view_buf, ns, 0, -1)
    for _, h in ipairs(hls) do
        vim.api.nvim_buf_set_extmark(view_buf, ns, h[1], h[2], {
            end_col = h[3],
            hl_group = h[4],
        })
    end

    vim.b[view_buf].csvtable_src = src_buf
    vim.b[view_buf].csvtable_line_map = line_to_src
    vim.b[view_buf].csvtable_row_starts = row_starts
    vim.b[view_buf].csvtable_width = usable_w
end

local function jump_row(view_buf, delta)
    local starts = vim.b[view_buf].csvtable_row_starts
    if not starts or #starts == 0 then
        return
    end
    local cur = vim.api.nvim_win_get_cursor(0)[1]
    local target = starts[1]
    if delta > 0 then
        target = starts[#starts]
        for _, l in ipairs(starts) do
            if l > cur then
                target = l
                break
            end
        end
    else
        for i = #starts, 1, -1 do
            if starts[i] < cur then
                target = starts[i]
                break
            end
        end
    end
    vim.api.nvim_win_set_cursor(0, { target, 0 })
end

-- Switch from table view back to the raw CSV buffer at the matching row.
function M.to_raw(view_buf)
    view_buf = view_buf or vim.api.nvim_get_current_buf()
    local src_buf = vim.b[view_buf].csvtable_src
    if not src_buf or not vim.api.nvim_buf_is_valid(src_buf) then
        return
    end
    local win = vim.api.nvim_get_current_win()
    local cur_line = vim.api.nvim_win_get_cursor(win)[1]
    local map = vim.b[view_buf].csvtable_line_map or {}
    local target_line = map[cur_line] or 1
    local saved = vim.b[view_buf].csvtable_win_opts

    vim.b[src_buf].csvtable_raw = true
    vim.api.nvim_win_set_buf(win, src_buf)
    if saved then
        vim.wo[win].list = saved.list
        vim.wo[win].cursorcolumn = saved.cursorcolumn
    end
    local max_line = vim.api.nvim_buf_line_count(src_buf)
    vim.api.nvim_win_set_cursor(win, { math.min(target_line, max_line), 0 })
end

-- Open wrapped table view for a raw CSV buffer in the current window.
function M.open(src_buf)
    src_buf = src_buf or vim.api.nvim_get_current_buf()
    if vim.b[src_buf].csvtable_src then
        fill_view_buf(src_buf, vim.b[src_buf].csvtable_src, vim.api.nvim_get_current_win())
        return
    end

    local win = vim.api.nvim_get_current_win()
    local src_lnum = vim.api.nvim_win_get_cursor(win)[1]
    local saved_opts = {
        list = vim.wo[win].list,
        cursorcolumn = vim.wo[win].cursorcolumn,
    }
    local view_buf = vim.api.nvim_create_buf(false, true)

    vim.bo[view_buf].buftype = "nofile"
    vim.bo[view_buf].bufhidden = "wipe"
    vim.bo[view_buf].swapfile = false
    vim.bo[view_buf].filetype = "csvtable"

    local base_name = vim.fn.fnamemodify(vim.api.nvim_buf_get_name(src_buf), ":t")
    if base_name == "" then
        base_name = "buffer"
    end
    pcall(vim.api.nvim_buf_set_name, view_buf, "[CSV] " .. base_name)

    vim.b[view_buf].csvtable_win_opts = saved_opts
    vim.b[src_buf].csvtable_raw = false
    vim.api.nvim_win_set_buf(win, view_buf)
    vim.wo[win].wrap = false
    vim.wo[win].list = false
    vim.wo[win].cursorcolumn = false

    fill_view_buf(view_buf, src_buf, win)

    local map = vim.b[view_buf].csvtable_line_map or {}
    for lnum, mapped in ipairs(map) do
        if mapped >= src_lnum then
            vim.api.nvim_win_set_cursor(win, { lnum, 0 })
            break
        end
    end

    local map_opts = { buffer = view_buf, silent = true, nowait = true }
    vim.keymap.set("n", "<leader>t", function() M.to_raw(view_buf) end, vim.tbl_extend("force", map_opts, { desc = "CSV raw view" }))
    vim.keymap.set("n", "e", function() M.to_raw(view_buf) end, vim.tbl_extend("force", map_opts, { desc = "Edit raw CSV row" }))
    vim.keymap.set("n", "<CR>", function() M.to_raw(view_buf) end, vim.tbl_extend("force", map_opts, { desc = "Edit raw CSV row" }))
    vim.keymap.set("n", "i", function() M.to_raw(view_buf) end, vim.tbl_extend("force", map_opts, { desc = "Edit raw CSV row" }))
    vim.keymap.set("n", "r", function() fill_view_buf(view_buf, src_buf, vim.api.nvim_get_current_win()) end, vim.tbl_extend("force", map_opts, { desc = "Refresh CSV table" }))
    vim.keymap.set("n", "}", function() jump_row(view_buf, 1) end, vim.tbl_extend("force", map_opts, { desc = "Next CSV row" }))
    vim.keymap.set("n", "{", function() jump_row(view_buf, -1) end, vim.tbl_extend("force", map_opts, { desc = "Previous CSV row" }))
end

function M.toggle()
    local buf = vim.api.nvim_get_current_buf()
    if vim.b[buf].csvtable_src then
        M.to_raw(buf)
    else
        M.open(buf)
    end
end

local function refresh_visible()
    for _, win in ipairs(vim.api.nvim_list_wins()) do
        local buf = vim.api.nvim_win_get_buf(win)
        local src = vim.b[buf].csvtable_src
        if src and vim.api.nvim_buf_is_valid(src) then
            local usable_w = window_usable_width(win)
            if usable_w ~= vim.b[buf].csvtable_width then
                local cur = vim.api.nvim_win_get_cursor(win)[1]
                local old_map = vim.b[buf].csvtable_line_map or {}
                local src_lnum = old_map[cur] or 1
                fill_view_buf(buf, src, win)
                local new_map = vim.b[buf].csvtable_line_map or {}
                for lnum, mapped in ipairs(new_map) do
                    if mapped >= src_lnum then
                        vim.api.nvim_win_set_cursor(win, { lnum, 0 })
                        break
                    end
                end
            end
        end
    end
end

function M.setup(opts)
    M.config = vim.tbl_extend("force", M.config, opts or {})
    setup_highlights()

    vim.api.nvim_create_user_command("CsvTable", function()
        M.toggle()
    end, { desc = "Toggle wrapped CSV table view" })

    vim.api.nvim_create_autocmd("ColorScheme", {
        group = group,
        callback = setup_highlights,
    })

    vim.api.nvim_create_autocmd({ "VimResized", "WinResized" }, {
        group = group,
        callback = refresh_visible,
    })

    vim.api.nvim_create_autocmd({ "BufReadPost", "FileType" }, {
        group = group,
        pattern = { "*.csv", "*.tsv", "csv", "tsv" },
        callback = function(ev)
            local buf = ev.buf
            vim.keymap.set("n", "<leader>t", function() M.toggle() end, {
                buffer = buf,
                silent = true,
                desc = "Toggle CSV table view",
            })
            if not M.config.auto or vim.b[buf].csvtable_raw or vim.b[buf].csvtable_opened then
                return
            end
            if vim.api.nvim_buf_line_count(buf) > M.config.max_auto_lines then
                return
            end
            vim.b[buf].csvtable_opened = true
            vim.schedule(function()
                if vim.api.nvim_buf_is_valid(buf) and vim.api.nvim_get_current_buf() == buf then
                    M.open(buf)
                end
            end)
        end,
    })
end

M.setup()

return M
