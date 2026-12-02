return {
    {
        'nvim-treesitter/nvim-treesitter',
        version = '*',
        config = function()
            local cache_home = vim.env.XDG_CACHE_HOME
            if not cache_home or cache_home == '' then
                cache_home = vim.fn.expand('~/.cache')
            end
            local fol_tree_root = cache_home .. '/fol'
            local fol_tree_parser = fol_tree_root .. '/src/parser.c'
            local parsers = require('nvim-treesitter.parsers')
            local install = require('nvim-treesitter.install')
            local parser_config = parsers.get_parser_configs()

            local function resolve_fol_cmd()
                for _, name in ipairs({ 'folc' }) do
                    local on_path = vim.fn.exepath(name)
                    if on_path ~= '' then
                        return on_path
                    end
                end
                for _, candidate in ipairs({
                    vim.fn.expand('~/data/code/bresilla/fol/target/debug/folc'),
                    vim.fn.expand('~/data/code/bresilla/fol/target/release/folc'),
                }) do
                    if vim.fn.executable(candidate) == 1 then
                        return candidate
                    end
                end
                if vim.env.FOL_HOME and vim.env.FOL_HOME ~= '' then
                    local fol_bin = vim.fn.exepath('fol')
                    if fol_bin ~= '' then
                        return fol_bin
                    end
                end
                return nil
            end

            local function resolve_cc()
                for _, name in ipairs({ 'cc', 'gcc', 'clang' }) do
                    local on_path = vim.fn.exepath(name)
                    if on_path ~= '' then
                        return on_path
                    end
                end
                return nil
            end

            local function installed_parser_path()
                return vim.api.nvim_get_runtime_file('parser/fol.so', false)[1]
            end

            local function target_parser_path()
                local existing = installed_parser_path()
                if existing then
                    return existing
                end
                local ts_dir = vim.fn.stdpath('data') .. '/lazy/nvim-treesitter/parser'
                vim.fn.mkdir(ts_dir, 'p')
                return ts_dir .. '/fol.so'
            end

            local function fol_binary_mtime()
                local exe = resolve_fol_cmd()
                if not exe then
                    return nil
                end
                local st = vim.loop.fs_stat(exe)
                return st and st.mtime.sec or nil
            end

            local function fol_parser_is_stale()
                local parser = installed_parser_path()
                if not parser then
                    return true
                end
                local binary_mtime = fol_binary_mtime()
                if not binary_mtime then
                    return false
                end
                local st = vim.loop.fs_stat(parser)
                if not st then
                    return true
                end
                return binary_mtime > st.mtime.sec
            end

            local function ensure_fol_tree_bundle(force)
                if not force and vim.fn.filereadable(fol_tree_parser) == 1 then
                    return true
                end

                local fol_bin = resolve_fol_cmd()
                if not fol_bin then
                    return vim.fn.filereadable(fol_tree_parser) == 1
                end

                vim.fn.mkdir(fol_tree_root, 'p')
                local result = vim.system(
                    { fol_bin, 'tool', 'tree', 'generate', fol_tree_root },
                    { text = true }
                ):wait()

                if result.code ~= 0 then
                    local message = result.stderr
                    if message == nil or message == '' then
                        message = result.stdout
                    end
                    if message == nil or message == '' then
                        message = 'unknown tree-sitter generation failure'
                    end
                    vim.notify(
                        'Failed to generate the FOL tree-sitter bundle:\n' .. message,
                        vim.log.levels.ERROR
                    )
                    return vim.fn.filereadable(fol_tree_parser) == 1
                end

                return vim.fn.filereadable(fol_tree_parser) == 1
            end

            local function compile_fol_parser()
                local cc = resolve_cc()
                if not cc or vim.fn.filereadable(fol_tree_parser) ~= 1 then
                    return false
                end
                local dest = target_parser_path()
                local tmp = dest .. '.tmp'
                local result = vim.system(
                    { cc, '-shared', '-fPIC', '-O0', '-I' .. fol_tree_root .. '/src', fol_tree_parser, '-o', tmp },
                    { text = true }
                ):wait()
                if result.code ~= 0 then
                    vim.fn.delete(tmp)
                    vim.notify(
                        'Failed to compile FOL tree-sitter parser:\n' .. (result.stderr or ''),
                        vim.log.levels.ERROR
                    )
                    return false
                end
                vim.fn.rename(tmp, dest)

                local helix_grammars = vim.fn.expand('~/.local/share/helix/grammars')
                if vim.fn.isdirectory(helix_grammars) == 1 then
                    vim.loop.fs_copyfile(dest, helix_grammars .. '/fol.so')
                end
                return true
            end

            local function install_command(command_name, opts)
                local command = install.commands[command_name]
                local runner = opts.bang and command['run!'] or command.run
                runner(unpack(opts.fargs))
            end

            local function wrap_fol_install(command_name, user_command_name)
                vim.api.nvim_create_user_command(user_command_name, function(opts)
                    local rest = {}
                    for _, lang in ipairs(opts.fargs) do
                        if lang == 'fol' then
                            if ensure_fol_tree_bundle(opts.bang) then
                                compile_fol_parser()
                            end
                        else
                            table.insert(rest, lang)
                        end
                    end
                    if #rest > 0 then
                        install_command(command_name, { bang = opts.bang, fargs = rest })
                    end
                end, {
                    bang = true,
                    nargs = '+',
                    complete = 'custom,nvim_treesitter#installable_parsers',
                    force = true,
                })
            end

            parser_config.fol = {
                install_info = {
                    url = fol_tree_root,
                    files = { 'src/parser.c' },
                    generate_requires_npm = false,
                    requires_generate_from_grammar = false,
                },
                filetype = 'fol',
            }

            local tree = require('nvim-treesitter.configs')
            tree.setup {
                ensure_installed = { "c", "cpp", "lua", "vim", "vimdoc", "query", "markdown", "markdown_inline" },
                sync_install = false,
                auto_install = false,
                ignore_install = { "javascript" },
                highlight = {
                    enable = true,
                    disable = function(lang, buf)
                        local max_filesize = 200 * 1024
                        local ok, stats = pcall(vim.loop.fs_stat, vim.api.nvim_buf_get_name(buf))
                        if ok and stats and stats.size > max_filesize then
                            return true
                        end
                    end,
                    additional_vim_regex_highlighting = false,
                },
            }

            wrap_fol_install('TSInstall', 'TSInstall')
            wrap_fol_install('TSInstallSync', 'TSInstallSync')

            local fol_stale = fol_parser_is_stale()
            if ensure_fol_tree_bundle(fol_stale) then
                vim.opt.runtimepath:prepend(fol_tree_root)
                if fol_stale or not parsers.has_parser('fol') then
                    compile_fol_parser()
                end
            end
        end,
    },
}
