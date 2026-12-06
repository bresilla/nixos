from typing import Any

from kitty.boss import Boss
from kitty.fast_data_types import cell_size_for_window, get_options, pt_to_px
from kitty.window import Window


def _configured_padding_pt(window: Window, edge: str) -> float:
    opts = get_options()
    tab = window.tabref()
    if tab is not None and tab.has_single_window_visible():
        single = getattr(opts.single_window_padding_width, edge)
        if single > -0.1:
            return float(single)
    return float(getattr(opts.window_padding_width, edge))


def _apply_hexe_margin(window: Window, spec: str) -> None:
    edges = ('top', 'bottom', 'left', 'right')
    if not spec:
        for edge in edges:
            window.patch_edge_width('padding', edge, None)
    else:
        parts = spec.split(',')
        if len(parts) != 4:
            return
        try:
            top, bottom, left, right = (max(0, int(p)) for p in parts)
        except ValueError:
            return
        cell_w, cell_h = cell_size_for_window(window.os_window_id)
        px_per_pt = max(1.0, float(pt_to_px(1.0, window.os_window_id)))
        cell_pt = {
            'top': (top * cell_h) / px_per_pt,
            'bottom': (bottom * cell_h) / px_per_pt,
            'left': (left * cell_w) / px_per_pt,
            'right': (right * cell_w) / px_per_pt,
        }
        for edge in edges:
            base = _configured_padding_pt(window, edge)
            window.patch_edge_width('padding', edge, max(0.0, base - cell_pt[edge]))
    tab = window.tabref()
    if tab is not None:
        tab.relayout()


def on_set_user_var(boss: Boss, window: Window, data: dict[str, Any]) -> None:
    if data.get('key') != 'hexe_margin':
        return
    val = data.get('value')
    _apply_hexe_margin(window, val if isinstance(val, str) else '')
