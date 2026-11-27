/* Copyright (c) 2026 Orrnn */

export interface OrrnnApiEntry {
  readonly name: string;
  readonly category: 'ta' | 'array' | 'map' | 'matrix' | 'draw' | 'math' | 'str' | 'color' | 'input' | 'trade' | 'core';
  readonly signature: string;
  readonly summary: string;
}

export const ORRNN_API_CATALOG: readonly OrrnnApiEntry[] = [
  // ── 54 Technical Analysis (ta.*) ──────────────────────────────────────────
  { name: 'ta.sma', category: 'ta', signature: 'ta.sma(source, length) -> float', summary: 'Simple moving average' },
  { name: 'ta.ema', category: 'ta', signature: 'ta.ema(source, length) -> float', summary: 'Exponential moving average' },
  { name: 'ta.rma', category: 'ta', signature: 'ta.rma(source, length) -> float', summary: 'Wilder moving average' },
  { name: 'ta.wma', category: 'ta', signature: 'ta.wma(source, length) -> float', summary: 'Weighted moving average' },
  { name: 'ta.hma', category: 'ta', signature: 'ta.hma(source, length) -> float', summary: 'Hull moving average' },
  { name: 'ta.dema', category: 'ta', signature: 'ta.dema(source, length) -> float', summary: 'Double exponential moving average' },
  { name: 'ta.tema', category: 'ta', signature: 'ta.tema(source, length) -> float', summary: 'Triple exponential moving average' },
  { name: 'ta.vwma', category: 'ta', signature: 'ta.vwma(source, length) -> float', summary: 'Volume-weighted moving average' },
  { name: 'ta.vwap', category: 'ta', signature: 'ta.vwap([source]) -> float', summary: 'Cumulative VWAP' },
  { name: 'ta.rsi', category: 'ta', signature: 'ta.rsi(source, length) -> float', summary: 'Relative Strength Index (0-100)' },
  { name: 'ta.tr', category: 'ta', signature: 'ta.tr([handle_na]) -> float', summary: 'True Range' },
  { name: 'ta.atr', category: 'ta', signature: 'ta.atr(length) -> float', summary: 'Average True Range' },
  { name: 'ta.stdev', category: 'ta', signature: 'ta.stdev(source, length, [biased]) -> float', summary: 'Standard deviation' },
  { name: 'ta.macd', category: 'ta', signature: 'ta.macd(source, fastlen, slowlen, siglen) -> [macd, signal, hist]', summary: 'MACD tuple/object' },
  { name: 'ta.bb', category: 'ta', signature: 'ta.bb(source, length, mult) -> [middle, upper, lower]', summary: 'Bollinger Bands' },
  { name: 'ta.kc', category: 'ta', signature: 'ta.kc(source, length, mult) -> [middle, upper, lower]', summary: 'Keltner Channels' },
  { name: 'ta.dc', category: 'ta', signature: 'ta.dc(length) -> [middle, upper, lower]', summary: 'Donchian Channels' },
  { name: 'ta.stoch', category: 'ta', signature: 'ta.stoch(high, low, close, k_len, d_len) -> [k, d]', summary: 'Stochastic Oscillator' },
  { name: 'ta.stochrsi', category: 'ta', signature: 'ta.stochrsi(src, rsi_len, stoch_len, k_smooth, d_smooth) -> [k, d]', summary: 'Stochastic RSI' },
  { name: 'ta.supertrend', category: 'ta', signature: 'ta.supertrend(factor, atr_period) -> [value, direction]', summary: 'SuperTrend value and trend direction (-1 bull, +1 bear)' },
  { name: 'ta.dmi', category: 'ta', signature: 'ta.dmi(di_length, adx_smoothing) -> [+di, -di, adx]', summary: 'Directional Movement Index' },
  { name: 'ta.adx', category: 'ta', signature: 'ta.adx(length) -> float', summary: 'Average Directional Index' },
  { name: 'ta.sar', category: 'ta', signature: 'ta.sar(start, inc, max) -> float', summary: 'Parabolic SAR' },
  { name: 'ta.ichimoku', category: 'ta', signature: 'ta.ichimoku([tenkan], [kijun], [senkou_b]) -> [t, k, spanA, spanB, chikou]', summary: 'Ichimoku Cloud' },
  { name: 'ta.pivothigh', category: 'ta', signature: 'ta.pivothigh([source], leftbars, rightbars) -> float', summary: 'Pivot high price or na' },
  { name: 'ta.pivotlow', category: 'ta', signature: 'ta.pivotlow([source], leftbars, rightbars) -> float', summary: 'Pivot low price or na' },
  { name: 'ta.highest', category: 'ta', signature: 'ta.highest([source], length) -> float', summary: 'Highest value over lookback' },
  { name: 'ta.lowest', category: 'ta', signature: 'ta.lowest([source], length) -> float', summary: 'Lowest value over lookback' },
  { name: 'ta.highestbars', category: 'ta', signature: 'ta.highestbars([source], length) -> int', summary: 'Offset to highest bar' },
  { name: 'ta.lowestbars', category: 'ta', signature: 'ta.lowestbars([source], length) -> int', summary: 'Offset to lowest bar' },
  { name: 'ta.crossover', category: 'ta', signature: 'ta.crossover(a, b) -> bool', summary: 'True when a crosses above b' },
  { name: 'ta.crossunder', category: 'ta', signature: 'ta.crossunder(a, b) -> bool', summary: 'True when a crosses below b' },
  { name: 'ta.cross', category: 'ta', signature: 'ta.cross(a, b) -> bool', summary: 'True on crossover or crossunder' },
  { name: 'ta.change', category: 'ta', signature: 'ta.change(source, [length]) -> float', summary: 'Difference source - source[length]' },
  { name: 'ta.rising', category: 'ta', signature: 'ta.rising(source, length) -> bool', summary: 'True if monotonically rising' },
  { name: 'ta.falling', category: 'ta', signature: 'ta.falling(source, length) -> bool', summary: 'True if monotonically falling' },
  { name: 'ta.barssince', category: 'ta', signature: 'ta.barssince(condition) -> int', summary: 'Bars since condition was true' },
  { name: 'ta.valuewhen', category: 'ta', signature: 'ta.valuewhen(condition, source, occurrence) -> float', summary: 'Value of source on nth prior true condition' },
  { name: 'ta.cum', category: 'ta', signature: 'ta.cum(source) -> float', summary: 'Cumulative sum' },
  { name: 'ta.linreg', category: 'ta', signature: 'ta.linreg(source, length, [offset]) -> float', summary: 'Linear regression value' },
  { name: 'ta.cci', category: 'ta', signature: 'ta.cci(source, length) -> float', summary: 'Commodity Channel Index' },
  { name: 'ta.wpr', category: 'ta', signature: 'ta.wpr(length) -> float', summary: 'Williams %R (-100 to 0)' },
  { name: 'ta.mfi', category: 'ta', signature: 'ta.mfi(source, length) -> float', summary: 'Money Flow Index' },
  { name: 'ta.obv', category: 'ta', signature: 'ta.obv() -> float', summary: 'On-Balance Volume' },
  { name: 'ta.roc', category: 'ta', signature: 'ta.roc(source, length) -> float', summary: 'Rate of Change (%)' },
  { name: 'ta.mom', category: 'ta', signature: 'ta.mom(source, length) -> float', summary: 'Momentum' },
  { name: 'ta.ao', category: 'ta', signature: 'ta.ao() -> float', summary: 'Awesome Oscillator' },
  { name: 'ta.trix', category: 'ta', signature: 'ta.trix(source, length) -> float', summary: 'TRIX triple-smoothed ROC' },
  { name: 'ta.cmo', category: 'ta', signature: 'ta.cmo(source, length) -> float', summary: 'Chande Momentum Oscillator' },
  { name: 'ta.ppo', category: 'ta', signature: 'ta.ppo(source, fast, slow, signal) -> [ppo, signal, hist]', summary: 'Percentage Price Oscillator' },
  { name: 'ta.cmf', category: 'ta', signature: 'ta.cmf(length) -> float', summary: 'Chaikin Money Flow' },
  { name: 'ta.adl', category: 'ta', signature: 'ta.adl() -> float', summary: 'Accumulation/Distribution Line' },
  { name: 'ta.pvt', category: 'ta', signature: 'ta.pvt() -> float', summary: 'Price Volume Trend' },
  { name: 'ta.bop', category: 'ta', signature: 'ta.bop() -> float', summary: 'Balance of Power' },

  // ── Collections: array.*, map.*, matrix.* ─────────────────────────────────
  { name: 'array.new', category: 'array', signature: 'array.new(size, [initial_value]) -> array', summary: 'Create mutable float array' },
  { name: 'array.new_float', category: 'array', signature: 'array.new_float([size], [initial_value]) -> array', summary: 'Create float array' },
  { name: 'array.new_int', category: 'array', signature: 'array.new_int([size], [initial_value]) -> array', summary: 'Create int array' },
  { name: 'array.new_bool', category: 'array', signature: 'array.new_bool([size], [initial_value]) -> array', summary: 'Create bool array' },
  { name: 'array.new_string', category: 'array', signature: 'array.new_string([size], [initial_value]) -> array', summary: 'Create string array' },
  { name: 'array.new_box', category: 'array', signature: 'array.new_box([size]) -> array', summary: 'Create box handle array' },
  { name: 'array.new_line', category: 'array', signature: 'array.new_line([size]) -> array', summary: 'Create line handle array' },
  { name: 'array.new_label', category: 'array', signature: 'array.new_label([size]) -> array', summary: 'Create label handle array' },
  { name: 'array.from', category: 'array', signature: 'array.from(v1, v2, ...) -> array', summary: 'Create array from literal values' },
  { name: 'array.size', category: 'array', signature: 'array.size(id) -> int', summary: 'Number of elements in array' },
  { name: 'array.get', category: 'array', signature: 'array.get(id, index) -> any', summary: 'Read element at index' },
  { name: 'array.set', category: 'array', signature: 'array.set(id, index, value) -> any', summary: 'Write element at index' },
  { name: 'array.push', category: 'array', signature: 'array.push(id, value) -> int', summary: 'Append element to end' },
  { name: 'array.pop', category: 'array', signature: 'array.pop(id) -> any', summary: 'Remove and return last element' },
  { name: 'array.shift', category: 'array', signature: 'array.shift(id) -> any', summary: 'Remove and return first element' },
  { name: 'array.unshift', category: 'array', signature: 'array.unshift(id, value) -> int', summary: 'Prepend element at start' },
  { name: 'array.insert', category: 'array', signature: 'array.insert(id, index, value) -> void', summary: 'Insert element at index' },
  { name: 'array.remove', category: 'array', signature: 'array.remove(id, index) -> any', summary: 'Remove element at index' },
  { name: 'array.resize', category: 'array', signature: 'array.resize(id, size, [fill]) -> int', summary: 'Resize array' },
  { name: 'array.clear', category: 'array', signature: 'array.clear(id) -> void', summary: 'Remove all elements' },
  { name: 'array.copy', category: 'array', signature: 'array.copy(id) -> array', summary: 'Shallow copy array' },
  { name: 'array.slice', category: 'array', signature: 'array.slice(id, from, [to]) -> array', summary: 'Slice range into new array' },
  { name: 'array.reverse', category: 'array', signature: 'array.reverse(id) -> array', summary: 'Reverse array in-place' },
  { name: 'array.sort', category: 'array', signature: 'array.sort(id, [order]) -> array', summary: 'Sort array ("ascending" | "descending")' },
  { name: 'array.includes', category: 'array', signature: 'array.includes(id, value) -> bool', summary: 'True if element exists' },
  { name: 'array.indexof', category: 'array', signature: 'array.indexof(id, value) -> int', summary: 'Index of element or -1' },
  { name: 'array.min', category: 'array', signature: 'array.min(id, [nth]) -> float', summary: 'Minimum or nth smallest value' },
  { name: 'array.max', category: 'array', signature: 'array.max(id, [nth]) -> float', summary: 'Maximum or nth largest value' },
  { name: 'array.sum', category: 'array', signature: 'array.sum(id) -> float', summary: 'Sum of elements' },
  { name: 'array.avg', category: 'array', signature: 'array.avg(id) -> float', summary: 'Mean of elements' },
  { name: 'array.median', category: 'array', signature: 'array.median(id) -> float', summary: 'Median value' },
  { name: 'array.stdev', category: 'array', signature: 'array.stdev(id, [biased]) -> float', summary: 'Standard deviation of array' },
  { name: 'array.percentile', category: 'array', signature: 'array.percentile(id, pct) -> float', summary: 'Linear interpolated percentile (0-100)' },

  { name: 'map.new', category: 'map', signature: 'map.new() -> map', summary: 'Create empty ordered map' },
  { name: 'map.put', category: 'map', signature: 'map.put(id, key, value) -> any', summary: 'Set key-value pair' },
  { name: 'map.get', category: 'map', signature: 'map.get(id, key) -> any', summary: 'Get value for key or na' },
  { name: 'map.remove', category: 'map', signature: 'map.remove(id, key) -> any', summary: 'Delete key and return prior value' },
  { name: 'map.contains', category: 'map', signature: 'map.contains(id, key) -> bool', summary: 'True if key exists in map' },
  { name: 'map.keys', category: 'map', signature: 'map.keys(id) -> array', summary: 'Return array of keys' },
  { name: 'map.values', category: 'map', signature: 'map.values(id) -> array', summary: 'Return array of values' },
  { name: 'map.size', category: 'map', signature: 'map.size(id) -> int', summary: 'Number of entries in map' },
  { name: 'map.clear', category: 'map', signature: 'map.clear(id) -> void', summary: 'Remove all keys from map' },
  { name: 'map.copy', category: 'map', signature: 'map.copy(id) -> map', summary: 'Clone map handle' },

  { name: 'matrix.new', category: 'matrix', signature: 'matrix.new(rows, cols, [initial_value]) -> matrix', summary: 'Create rows x cols numeric matrix' },
  { name: 'matrix.rows', category: 'matrix', signature: 'matrix.rows(id) -> int', summary: 'Row count' },
  { name: 'matrix.columns', category: 'matrix', signature: 'matrix.columns(id) -> int', summary: 'Column count' },
  { name: 'matrix.get', category: 'matrix', signature: 'matrix.get(id, row, col) -> float', summary: 'Read cell (row, col)' },
  { name: 'matrix.set', category: 'matrix', signature: 'matrix.set(id, row, col, value) -> float', summary: 'Write cell (row, col)' },
  { name: 'matrix.fill', category: 'matrix', signature: 'matrix.fill(id, value, [r0], [r1], [c0], [c1]) -> void', summary: 'Fill slice with value' },
  { name: 'matrix.copy', category: 'matrix', signature: 'matrix.copy(id) -> matrix', summary: 'Clone matrix handle' },
  { name: 'matrix.transpose', category: 'matrix', signature: 'matrix.transpose(id) -> matrix', summary: 'Return transposed matrix' },
  { name: 'matrix.mult', category: 'matrix', signature: 'matrix.mult(m1, m2) -> matrix', summary: 'Matrix multiplication' },
  { name: 'matrix.sum', category: 'matrix', signature: 'matrix.sum(id) -> float', summary: 'Sum of finite elements' },
  { name: 'matrix.avg', category: 'matrix', signature: 'matrix.avg(id) -> float', summary: 'Average of finite elements' },

  // ── Drawings & Visual Lifecycle ──────────────────────────────────────────
  { name: 'draw.box', category: 'draw', signature: 'draw.box(id, left, top, right, bottom, ...)', summary: 'Draw or update keyed rectangular zone' },
  { name: 'draw.line', category: 'draw', signature: 'draw.line(id, x1, y1, x2, y2, ...)', summary: 'Draw or update keyed trendline' },
  { name: 'draw.label', category: 'draw', signature: 'draw.label(id, time, price, text, ...)', summary: 'Draw or update keyed label' },
  { name: 'draw.table', category: 'draw', signature: 'draw.table(id, position, cols, rows, ...)', summary: 'Create or update HUD corner table' },
  { name: 'draw.table_cell', category: 'draw', signature: 'draw.table_cell(id, col, row, text, [text_color], [bg_color])', summary: 'Set table cell content & style' },
  { name: 'draw.polyline', category: 'draw', signature: 'draw.polyline(points, [curved], [closed], [line_color], [fill_color], [line_width], [line_style])', summary: 'Draw polyline or curved polygon' },
  { name: 'draw.delete', category: 'draw', signature: 'draw.delete(id) -> void', summary: 'Delete box/line/label/table/polyline/fill by handle' },
  { name: 'draw.delete_all', category: 'draw', signature: 'draw.delete_all([kind]) -> void', summary: 'Delete all or typed drawings ("box"|"line"|"label"|"table"|"polyline")' },
  { name: 'draw.copy', category: 'draw', signature: 'draw.copy(id) -> string', summary: 'Duplicate box/line/label handle' },

  { name: 'box.new', category: 'draw', signature: 'box.new(left, top, right, bottom, [border_color], [border_width], [border_style], [extend], [bgcolor], [text], ...)', summary: 'Allocate new box handle' },
  { name: 'box.delete', category: 'draw', signature: 'box.delete(id) -> void', summary: 'Delete box handle' },
  { name: 'box.copy', category: 'draw', signature: 'box.copy(id) -> box', summary: 'Duplicate box' },
  { name: 'box.set_left', category: 'draw', signature: 'box.set_left(id, time) -> void', summary: 'Update box left timestamp' },
  { name: 'box.set_right', category: 'draw', signature: 'box.set_right(id, time) -> void', summary: 'Update box right timestamp' },
  { name: 'box.set_top', category: 'draw', signature: 'box.set_top(id, price) -> void', summary: 'Update box top price' },
  { name: 'box.set_bottom', category: 'draw', signature: 'box.set_bottom(id, price) -> void', summary: 'Update box bottom price' },
  { name: 'box.set_lefttop', category: 'draw', signature: 'box.set_lefttop(id, left, top) -> void', summary: 'Update box top-left' },
  { name: 'box.set_rightbottom', category: 'draw', signature: 'box.set_rightbottom(id, right, bottom) -> void', summary: 'Update box bottom-right' },
  { name: 'box.set_bgcolor', category: 'draw', signature: 'box.set_bgcolor(id, color) -> void', summary: 'Update box fill color' },
  { name: 'box.set_border_color', category: 'draw', signature: 'box.set_border_color(id, color) -> void', summary: 'Update box border color' },
  { name: 'box.set_border_width', category: 'draw', signature: 'box.set_border_width(id, width) -> void', summary: 'Update box border width' },
  { name: 'box.set_border_style', category: 'draw', signature: 'box.set_border_style(id, style) -> void', summary: '"solid" | "dashed" | "dotted"' },
  { name: 'box.set_extend', category: 'draw', signature: 'box.set_extend(id, extend) -> void', summary: '"none" | "left" | "right" | "both"' },
  { name: 'box.set_text', category: 'draw', signature: 'box.set_text(id, text) -> void', summary: 'Update box text' },
  { name: 'box.set_text_color', category: 'draw', signature: 'box.set_text_color(id, color) -> void', summary: 'Update box text color' },
  { name: 'box.get_top', category: 'draw', signature: 'box.get_top(id) -> float', summary: 'Read box top price' },
  { name: 'box.get_bottom', category: 'draw', signature: 'box.get_bottom(id) -> float', summary: 'Read box bottom price' },
  { name: 'box.get_left', category: 'draw', signature: 'box.get_left(id) -> int', summary: 'Read box left timestamp' },
  { name: 'box.get_right', category: 'draw', signature: 'box.get_right(id) -> int', summary: 'Read box right timestamp' },

  { name: 'line.new', category: 'draw', signature: 'line.new(x1, y1, x2, y2, [extend], [color], [style], [width]) -> line', summary: 'Allocate new line handle' },
  { name: 'line.delete', category: 'draw', signature: 'line.delete(id) -> void', summary: 'Delete line handle' },
  { name: 'line.copy', category: 'draw', signature: 'line.copy(id) -> line', summary: 'Duplicate line' },
  { name: 'line.set_xy1', category: 'draw', signature: 'line.set_xy1(id, x1, y1) -> void', summary: 'Update first endpoint' },
  { name: 'line.set_xy2', category: 'draw', signature: 'line.set_xy2(id, x2, y2) -> void', summary: 'Update second endpoint' },
  { name: 'line.set_x1', category: 'draw', signature: 'line.set_x1(id, x1) -> void', summary: 'Update x1 timestamp' },
  { name: 'line.set_y1', category: 'draw', signature: 'line.set_y1(id, y1) -> void', summary: 'Update y1 price' },
  { name: 'line.set_x2', category: 'draw', signature: 'line.set_x2(id, x2) -> void', summary: 'Update x2 timestamp' },
  { name: 'line.set_y2', category: 'draw', signature: 'line.set_y2(id, y2) -> void', summary: 'Update y2 price' },
  { name: 'line.set_color', category: 'draw', signature: 'line.set_color(id, color) -> void', summary: 'Update line color' },
  { name: 'line.set_width', category: 'draw', signature: 'line.set_width(id, width) -> void', summary: 'Update line width' },
  { name: 'line.set_style', category: 'draw', signature: 'line.set_style(id, style) -> void', summary: '"solid" | "dashed" | "dotted"' },
  { name: 'line.set_extend', category: 'draw', signature: 'line.set_extend(id, extend) -> void', summary: '"none" | "left" | "right" | "both"' },
  { name: 'line.get_x1', category: 'draw', signature: 'line.get_x1(id) -> int', summary: 'Read x1 timestamp' },
  { name: 'line.get_y1', category: 'draw', signature: 'line.get_y1(id) -> float', summary: 'Read y1 price' },
  { name: 'line.get_x2', category: 'draw', signature: 'line.get_x2(id) -> int', summary: 'Read x2 timestamp' },
  { name: 'line.get_y2', category: 'draw', signature: 'line.get_y2(id) -> float', summary: 'Read y2 price' },

  { name: 'label.new', category: 'draw', signature: 'label.new(x, y, text, [color], [style], [textcolor], [size]) -> label', summary: 'Allocate new label handle' },
  { name: 'label.delete', category: 'draw', signature: 'label.delete(id) -> void', summary: 'Delete label handle' },
  { name: 'label.copy', category: 'draw', signature: 'label.copy(id) -> label', summary: 'Duplicate label' },
  { name: 'label.set_xy', category: 'draw', signature: 'label.set_xy(id, x, y) -> void', summary: 'Move label anchor' },
  { name: 'label.set_x', category: 'draw', signature: 'label.set_x(id, x) -> void', summary: 'Update label timestamp' },
  { name: 'label.set_y', category: 'draw', signature: 'label.set_y(id, y) -> void', summary: 'Update label price' },
  { name: 'label.set_text', category: 'draw', signature: 'label.set_text(id, text) -> void', summary: 'Update label text' },
  { name: 'label.set_color', category: 'draw', signature: 'label.set_color(id, color) -> void', summary: 'Update label background color' },
  { name: 'label.set_textcolor', category: 'draw', signature: 'label.set_textcolor(id, color) -> void', summary: 'Update label text color' },
  { name: 'label.set_style', category: 'draw', signature: 'label.set_style(id, style) -> void', summary: '"label_up"|"label_down"|"label_left"|"label_right"|"label_center"|"none"' },
  { name: 'label.set_size', category: 'draw', signature: 'label.set_size(id, size) -> void', summary: '"tiny"|"small"|"normal"|"large"|"huge"' },
  { name: 'label.get_x', category: 'draw', signature: 'label.get_x(id) -> int', summary: 'Read label timestamp' },
  { name: 'label.get_y', category: 'draw', signature: 'label.get_y(id) -> float', summary: 'Read label price' },
  { name: 'label.get_text', category: 'draw', signature: 'label.get_text(id) -> string', summary: 'Read label text' },

  { name: 'table.new', category: 'draw', signature: 'table.new(position, columns, rows, [bgcolor], [border_color]) -> table', summary: 'Allocate new table handle' },
  { name: 'table.delete', category: 'draw', signature: 'table.delete(id) -> void', summary: 'Delete table handle' },
  { name: 'table.cell', category: 'draw', signature: 'table.cell(id, col, row, text, [text_color], [bg_color]) -> table', summary: 'Set cell text and colors' },

  { name: 'polyline.new', category: 'draw', signature: 'polyline.new(points, [curved], [closed], [line_color], [fill_color], [line_width], [line_style]) -> polyline', summary: 'Draw polyline or closed polygon' },
  { name: 'polyline.delete', category: 'draw', signature: 'polyline.delete(id) -> void', summary: 'Delete polyline handle' },
  { name: 'chart.point.new', category: 'draw', signature: 'chart.point.new(time, price) -> point', summary: 'Construct point for polyline.new' },
  { name: 'chart.point.from_time', category: 'draw', signature: 'chart.point.from_time(time, price) -> point', summary: 'Alias of chart.point.new' },

  // ── Visuals, Math, Strings, Colors, Inputs & Trade ───────────────────────
  { name: 'plot', category: 'core', signature: 'plot(series, [title], [color], [linewidth], [style]) -> plot', summary: 'Render time series plot and return handle for fill()' },
  { name: 'hline', category: 'core', signature: 'hline(price, [title], [color], [linestyle], [linewidth]) -> hline', summary: 'Render horizontal price line' },
  { name: 'plot_shape', category: 'core', signature: 'plot_shape(condition, [title], [shape], [location], [color], [text], [size])', summary: 'Draw bar markers on true condition' },
  { name: 'fill', category: 'core', signature: 'fill(plot1, plot2, [color], [title]) -> fill', summary: 'Shade area between two plot handles' },
  { name: 'bgcolor', category: 'core', signature: 'bgcolor(color) -> void', summary: 'Tint chart pane background for current bar' },
  { name: 'barcolor', category: 'core', signature: 'barcolor(color) -> void', summary: 'Color candle body and wick for current bar' },
  { name: 'alert', category: 'core', signature: 'alert(title, [message]) -> bool', summary: 'Emit alert notification' },

  { name: 'math.abs', category: 'math', signature: 'math.abs(x) -> float', summary: 'Absolute value' },
  { name: 'math.max', category: 'math', signature: 'math.max(a, b, ...) -> float', summary: 'Maximum value' },
  { name: 'math.min', category: 'math', signature: 'math.min(a, b, ...) -> float', summary: 'Minimum value' },
  { name: 'math.sqrt', category: 'math', signature: 'math.sqrt(x) -> float', summary: 'Square root' },
  { name: 'math.pow', category: 'math', signature: 'math.pow(base, exp) -> float', summary: 'Power' },
  { name: 'math.log', category: 'math', signature: 'math.log(x) -> float', summary: 'Natural logarithm' },
  { name: 'math.log10', category: 'math', signature: 'math.log10(x) -> float', summary: 'Base-10 logarithm' },
  { name: 'math.exp', category: 'math', signature: 'math.exp(x) -> float', summary: 'Exponential e^x' },
  { name: 'math.round', category: 'math', signature: 'math.round(x) -> float', summary: 'Nearest integer' },
  { name: 'math.floor', category: 'math', signature: 'math.floor(x) -> float', summary: 'Floor integer' },
  { name: 'math.ceil', category: 'math', signature: 'math.ceil(x) -> float', summary: 'Ceiling integer' },
  { name: 'math.clamp', category: 'math', signature: 'math.clamp(x, min, max) -> float', summary: 'Clamp x within [min, max]' },
  { name: 'math.is_na', category: 'math', signature: 'math.is_na(x) -> bool', summary: 'True if x is NaN/na' },
  { name: 'math.nz', category: 'math', signature: 'math.nz(x, [replacement=0]) -> float', summary: 'Replace na/NaN with fallback' },
  { name: 'na', category: 'math', signature: 'na(x) -> bool | literal na', summary: 'Missing/NaN literal or predicate na(x)' },
  { name: 'nz', category: 'math', signature: 'nz(x, [replacement=0]) -> float', summary: 'Replace na/NaN with replacement' },
  { name: 'fixnan', category: 'math', signature: 'fixnan(x) -> float', summary: 'Carry forward last finite value' },

  { name: 'str.tostring', category: 'str', signature: 'str.tostring(val, [format]) -> string', summary: 'Format number/bool/value as string' },
  { name: 'str.format', category: 'str', signature: 'str.format(template, arg0, arg1, ...) -> string', summary: 'Positional {0} / {0,number,0.00} formatter' },
  { name: 'str.length', category: 'str', signature: 'str.length(s) -> int', summary: 'String character length' },
  { name: 'str.contains', category: 'str', signature: 'str.contains(s, sub) -> bool', summary: 'True if substring exists' },
  { name: 'str.upper', category: 'str', signature: 'str.upper(s) -> string', summary: 'Uppercase string' },
  { name: 'str.lower', category: 'str', signature: 'str.lower(s) -> string', summary: 'Lowercase string' },
  { name: 'str.split', category: 'str', signature: 'str.split(s, sep) -> array<string>', summary: 'Split string into string array' },
  { name: 'str.replace', category: 'str', signature: 'str.replace(s, target, rep, [occurrence]) -> string', summary: 'Replace first/nth/all (-1) occurrences' },

  { name: 'color.new', category: 'color', signature: 'color.new(color, transp) -> color', summary: 'Apply transparency 0-100 to color token' },
  { name: 'color.rgb', category: 'color', signature: 'color.rgb — r, g, b, [transp] -> color', summary: 'Create HSL-backed dynamic color with transparency' },
  { name: 'color.info', category: 'color', signature: 'color.info -> color', summary: 'RTX5 theme info accent' },
  { name: 'color.profit', category: 'color', signature: 'color.profit -> color', summary: 'RTX5 theme profit color' },
  { name: 'color.loss', category: 'color', signature: 'color.loss -> color', summary: 'RTX5 theme loss color' },
  { name: 'color.warning', category: 'color', signature: 'color.warning -> color', summary: 'RTX5 theme warning color' },
  { name: 'color.green', category: 'color', signature: 'color.green -> color', summary: 'TradingView green' },
  { name: 'color.red', category: 'color', signature: 'color.red -> color', summary: 'TradingView red' },
  { name: 'color.blue', category: 'color', signature: 'color.blue -> color', summary: 'TradingView blue' },
  { name: 'color.purple', category: 'color', signature: 'color.purple -> color', summary: 'TradingView purple' },
  { name: 'color.teal', category: 'color', signature: 'color.teal -> color', summary: 'TradingView teal' },
  { name: 'color.orange', category: 'color', signature: 'color.orange -> color', summary: 'TradingView orange' },
  { name: 'color.white', category: 'color', signature: 'color.white -> color', summary: 'White' },
  { name: 'color.gray', category: 'color', signature: 'color.gray -> color', summary: 'Neutral gray' },
  { name: 'color.transparent', category: 'color', signature: 'color.transparent -> color', summary: 'Fully transparent token' },

  {
    name: 'input.int',
    category: 'input',
    signature: 'input.int(defval, [title], [min|minval], [max|maxval], [step], [group], [tooltip|description], [unit]) -> int',
    summary: 'Integer user input with optional range, step, group, tooltip/description, and unit metadata',
  },
  {
    name: 'input.float',
    category: 'input',
    signature: 'input.float(defval, [title], [min|minval], [max|maxval], [step], [group], [tooltip|description], [unit]) -> float',
    summary: 'Float user input with optional range, step, group, tooltip/description, and unit metadata',
  },
  {
    name: 'input.bool',
    category: 'input',
    signature: 'input.bool(defval, [title], [group], [tooltip|description]) -> bool',
    summary: 'Boolean checkbox input with optional group and tooltip/description metadata',
  },
  {
    name: 'input.string',
    category: 'input',
    signature: 'input.string(defval, [title], [group], [tooltip|description], [unit]) -> string',
    summary: 'Text input with optional group, tooltip/description, and unit metadata',
  },
  {
    name: 'input.color',
    category: 'input',
    signature: 'input.color(defval, [title], [group], [tooltip|description]) -> color',
    summary: 'Color input with optional group and tooltip/description metadata',
  },
  {
    name: 'input.source',
    category: 'input',
    signature: 'input.source(defval, [title], [group], [tooltip|description]) -> float',
    summary: 'Price series source selector with optional group and tooltip/description metadata',
  },
  {
    name: 'input.enum',
    category: 'input',
    signature: 'input.enum(defval, [title], options, [group], [tooltip|description], [unit]) -> string',
    summary: 'Dropdown enum selector with optional group, tooltip/description, and unit metadata',
  },
  {
    name: 'input.timeframe',
    category: 'input',
    signature: 'input.timeframe(defval, [title], [group], [tooltip|description]) -> string',
    summary: 'Timeframe string input with optional group and tooltip/description metadata',
  },
  {
    name: 'input.symbol',
    category: 'input',
    signature: 'input.symbol(defval, [title], [group], [tooltip|description]) -> string',
    summary: 'Symbol string input with optional group and tooltip/description metadata',
  },

  { name: 'trade.buy', category: 'trade', signature: 'trade.buy(lots, [sl], [tp], [comment]) -> bool', summary: 'Market buy order (strategy/algo only)' },
  { name: 'trade.sell', category: 'trade', signature: 'trade.sell(lots, [sl], [tp], [comment]) -> bool', summary: 'Market sell order (strategy/algo only)' },
  { name: 'trade.buy_limit', category: 'trade', signature: 'trade.buy_limit(lots, price, [sl], [tp], [comment]) -> bool', summary: 'Pending buy limit order' },
  { name: 'trade.sell_limit', category: 'trade', signature: 'trade.sell_limit(lots, price, [sl], [tp], [comment]) -> bool', summary: 'Pending sell limit order' },
  { name: 'trade.buy_stop', category: 'trade', signature: 'trade.buy_stop(lots, price, [sl], [tp], [comment]) -> bool', summary: 'Pending buy stop order' },
  { name: 'trade.sell_stop', category: 'trade', signature: 'trade.sell_stop(lots, price, [sl], [tp], [comment]) -> bool', summary: 'Pending sell stop order' },
  { name: 'trade.modify', category: 'trade', signature: 'trade.modify([sl], [tp], [ticket]) -> bool', summary: 'Modify active order/position' },
  { name: 'trade.close', category: 'trade', signature: 'trade.close([lots], [comment], [ticket]) -> bool', summary: 'Close current/selected position' },
  { name: 'trade.close_all', category: 'trade', signature: 'trade.close_all([comment]) -> bool', summary: 'Close all open positions' },
  { name: 'trade.cancel', category: 'trade', signature: 'trade.cancel(ticket) -> bool', summary: 'Cancel pending order' },
  { name: 'trade.cancel_all', category: 'trade', signature: 'trade.cancel_all() -> bool', summary: 'Cancel all pending orders' },
];

const ENTRY_BY_NAME = new Map<string, OrrnnApiEntry>(ORRNN_API_CATALOG.map((e) => [e.name, e]));

export interface CursorTokenContext {
  token: string;
  start: number;
  end: number;
  callEntry: OrrnnApiEntry | null;
}

export function extractCursorTokenContext(source: string, cursorPos: number): CursorTokenContext {
  const pos = Math.max(0, Math.min(source.length, cursorPos));
  let start = pos;
  while (start > 0 && /[A-Za-z0-9_.]/.test(source[start - 1])) {
    start--;
  }
  let end = pos;
  while (end < source.length && /[A-Za-z0-9_.]/.test(source[end])) {
    end++;
  }
  const token = source.slice(start, pos);
  const fullWord = source.slice(start, end);
  let callEntry = ENTRY_BY_NAME.get(fullWord) ?? ENTRY_BY_NAME.get(token) ?? null;

  if (!callEntry) {
    // Walk backwards for enclosing call name before '(' on same line
    const lineStart = source.lastIndexOf('\n', Math.max(0, pos - 1)) + 1;
    let depth = 0;
    for (let i = pos - 1; i >= lineStart; i--) {
      const ch = source[i];
      if (ch === ')') depth++;
      else if (ch === '(') {
        if (depth === 0) {
          let fnStart = i;
          while (fnStart > lineStart && /[A-Za-z0-9_.]/.test(source[fnStart - 1])) {
            fnStart--;
          }
          const fnName = source.slice(fnStart, i);
          callEntry = ENTRY_BY_NAME.get(fnName) ?? null;
          break;
        }
        depth--;
      }
    }
  }

  return { token, start, end, callEntry };
}

export function matchOrrnnAutocomplete(prefix: string, limit = 12): OrrnnApiEntry[] {
  const q = prefix.trim().toLowerCase();
  if (!q) return ORRNN_API_CATALOG.slice(0, limit);
  const starts: OrrnnApiEntry[] = [];
  const contains: OrrnnApiEntry[] = [];
  for (const item of ORRNN_API_CATALOG) {
    const low = item.name.toLowerCase();
    if (low.startsWith(q)) starts.push(item);
    else if (low.includes(q)) contains.push(item);
    if (starts.length >= limit) break;
  }
  return starts.concat(contains).slice(0, limit);
}
