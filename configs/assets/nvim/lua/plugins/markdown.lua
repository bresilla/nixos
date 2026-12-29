local md_opts = {
    heading = {
        enabled = true,
    },
    paragraph = {
        enabled = true,
    },
    code = {
        enabled = true,
    },
    pipe_table = {
        enabled = false,
        style = 'none',
    },
    win_options = {
        concealcursor = {
            rendered = 'nvc',
        },
    },
    anti_conceal = {
        enabled = false,
    },
    indent = {
        enabled = false,
    },
    sign = {
        enabled = false,
    },
    file_types = {
        'markdown',
        'markdown.pandoc',
        'markdown_inline',
        'markdown.pandoc.inline',
        'md',
        'rmd',
        'qmd',
        'pandoc.markdown',
        'pandoc.markdown.inline',
        'copilot-chat',
    },
}

return {
  {
    'MeanderingProgrammer/render-markdown.nvim',
    dependencies = { 'nvim-treesitter/nvim-treesitter' },
    init = function()
        vim.g.render_markdown_config = md_opts
    end,
    opts = md_opts,
  }
}
