/**
 * Shared CSS and pure-DOM client-side rendering primitives for MCP App widgets (§10.3).
 *
 * Security & host constraints:
 * - Zero external network requests (CSP `connectDomains: [], resourceDomains: []`).
 * - Compact inline JS/CSS so every widget stays well within ChatGPT's widget cache.
 * - Strict DOM construction only (`createElement`, `createElementNS`, `textContent`) — record data never becomes HTML.
 */

export const WIDGET_STYLE = `
:root {
	color-scheme: light dark;
	--w-bg: #fffbf8;
	--w-surface: #ffffff;
	--w-subtle: #fbf5fa;
	--w-hover: #f5ebf7;
	--w-fg: #280f32;
	--w-muted: #684f73;
	--w-faint: #8f7799;
	--w-border: #ecdff0;
	--w-border-strong: #dbc9e2;
	--w-primary: #a8329b;
	--w-primary-hover: #8f2884;
	--w-primary-fg: #ffffff;
	--w-accent-text: #a8329b;
	--w-soft: #f9eef8;
	--w-soft-fg: #7e2273;
	--w-success: #16a34a;
	--w-success-bg: #ecfdf5;
	--w-warning: #d97706;
	--w-warning-bg: #fffbeb;
	--w-danger: #dc2626;
	--w-danger-bg: #fef2f2;
	--w-danger-text: #b91c1c;
	--w-shadow: 0 1px 2px rgb(40 15 50 / 0.05), 0 1px 3px rgb(107 38 153 / 0.08);
	--w-shadow-lg: 0 12px 28px -8px rgb(107 38 153 / 0.22), 0 3px 8px -4px rgb(40 15 50 / 0.08);
	--w-radius: 10px;
	--w-radius-control: 8px;
	--w-font: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
	--w-title-weight: 600;
	--w-title-tracking: -0.015em;
	--w-title-scale: 1;
	--w-pad: 14px;
	--w-gap: 12px;
	--w-row: 38px;
}
@media (prefers-color-scheme: dark) {
	:root:not([data-theme="light"]) {
		--w-bg: #160c1a;
		--w-surface: #211426;
		--w-subtle: #27182e;
		--w-hover: #301d38;
		--w-fg: #f8f4fa;
		--w-muted: #bfaecd;
		--w-faint: #8f7c9c;
		--w-border: #3d2747;
		--w-border-strong: #533961;
		--w-primary: #b844ab;
		--w-primary-hover: #a8329b;
		--w-primary-fg: #ffffff;
		--w-accent-text: #e295f5;
		--w-soft: #311a3a;
		--w-soft-fg: #efc2fb;
		--w-success: #34d399;
		--w-success-bg: #112a22;
		--w-warning: #fbbf24;
		--w-warning-bg: #2e2411;
		--w-danger: #f87171;
		--w-danger-bg: #32161b;
		--w-danger-text: #fca5a5;
		--w-shadow: 0 1px 2px rgb(0 0 0 / 0.5);
		--w-shadow-lg: 0 10px 28px -8px rgb(0 0 0 / 0.72);
	}
}
:root[data-theme="dark"] {
	--w-bg: #160c1a;
	--w-surface: #211426;
	--w-subtle: #27182e;
	--w-hover: #301d38;
	--w-fg: #f8f4fa;
	--w-muted: #bfaecd;
	--w-faint: #8f7c9c;
	--w-border: #3d2747;
	--w-border-strong: #533961;
	--w-primary: #b844ab;
	--w-primary-hover: #a8329b;
	--w-primary-fg: #ffffff;
	--w-accent-text: #e295f5;
	--w-soft: #311a3a;
	--w-soft-fg: #efc2fb;
	--w-success: #34d399;
	--w-success-bg: #112a22;
	--w-warning: #fbbf24;
	--w-warning-bg: #2e2411;
	--w-danger: #f87171;
	--w-danger-bg: #32161b;
	--w-danger-text: #fca5a5;
	--w-shadow: 0 1px 2px rgb(0 0 0 / 0.5);
	--w-shadow-lg: 0 10px 28px -8px rgb(0 0 0 / 0.72);
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
	font: 13.5px/1.45 var(--w-font);
	color: var(--w-fg);
	background: var(--w-bg);
	padding: 14px 16px 16px;
	-webkit-font-smoothing: antialiased;
}
#root { display: flex; flex-direction: column; gap: var(--w-gap); position: relative; }
.w-num { font-variant-numeric: tabular-nums; }
.w-muted { color: var(--w-muted); font-size: 12px; }
.w-faint { color: var(--w-faint); font-size: 11.5px; }
.w-error {
	color: var(--w-danger-text);
	background: var(--w-danger-bg);
	border: 1px solid color-mix(in srgb, var(--w-danger) 30%, var(--w-border));
	border-radius: var(--w-radius-control);
	padding: 8px 12px;
	font-size: 12.5px;
}

/* Header */
.w-header {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 10px;
	flex-wrap: wrap;
	padding-bottom: 10px;
	border-bottom: 1px solid var(--w-border);
}
.w-header-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
.w-badge-icon {
	width: 28px;
	height: 28px;
	border-radius: 7px;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	font-weight: 700;
	font-size: 13px;
	flex-shrink: 0;
	box-shadow: 0 1px 2px rgb(0 0 0 / 0.12);
}
.w-title-wrap { display: flex; flex-direction: column; min-width: 0; }
.w-app-sub { display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--w-muted); font-weight: 500; }
.w-page-title {
	margin: 0;
	font-size: calc(17px * var(--w-title-scale));
	font-weight: var(--w-title-weight);
	letter-spacing: var(--w-title-tracking);
	line-height: 1.2;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.w-pill {
	display: inline-flex;
	align-items: center;
	gap: 4px;
	padding: 1px 7px;
	border-radius: 999px;
	font-size: 10.5px;
	font-weight: 600;
	background: var(--w-soft);
	color: var(--w-soft-fg);
}
.w-header-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.w-page-tabs {
	display: inline-flex;
	background: var(--w-subtle);
	border: 1px solid var(--w-border);
	border-radius: var(--w-radius-control);
	padding: 2px;
	gap: 2px;
}
.w-page-tab {
	font: inherit;
	font-size: 12px;
	font-weight: 500;
	padding: 4px 9px;
	border: 0;
	border-radius: calc(var(--w-radius-control) - 2px);
	background: transparent;
	color: var(--w-muted);
	cursor: pointer;
	transition: background .15s, color .15s;
}
.w-page-tab:hover { color: var(--w-fg); background: var(--w-hover); }
.w-page-tab[aria-current="page"] { background: var(--w-surface); color: var(--w-fg); box-shadow: var(--w-shadow); font-weight: 600; }

/* Buttons & Links */
.w-btn {
	font: inherit;
	font-size: 12.5px;
	font-weight: 500;
	display: inline-flex;
	align-items: center;
	gap: 5px;
	padding: 6px 12px;
	border-radius: var(--w-radius-control);
	border: 1px solid var(--w-border-strong);
	background: var(--w-surface);
	color: var(--w-fg);
	cursor: pointer;
	text-decoration: none;
	line-height: 1.25;
	transition: background .12s, border-color .12s, opacity .12s;
}
.w-btn:hover:not(:disabled) { background: var(--w-hover); border-color: var(--w-border-strong); }
.w-btn:disabled { opacity: 0.55; cursor: default; }
.w-btn.primary { background: var(--w-primary); border-color: var(--w-primary); color: var(--w-primary-fg); }
.w-btn.primary:hover:not(:disabled) { background: var(--w-primary-hover); border-color: var(--w-primary-hover); }
.w-btn.soft { background: var(--w-soft); border-color: transparent; color: var(--w-soft-fg); }
.w-btn.soft:hover:not(:disabled) { filter: brightness(0.96); }
.w-btn.danger { background: var(--w-danger); border-color: var(--w-danger); color: #fff; }
.w-btn.sm { padding: 4px 9px; font-size: 11.5px; }
.w-btn.ghost { border-color: transparent; background: transparent; color: var(--w-muted); padding: 4px 7px; font-size: 11.5px; }
.w-btn.ghost:hover:not(:disabled) { background: var(--w-hover); color: var(--w-fg); }
.w-link { color: var(--w-accent-text); text-decoration: none; font-weight: 500; }
.w-link:hover { text-decoration: underline; }

/* 12-Column Responsive Dashboard Grid */
.w-grid-row {
	display: grid;
	grid-template-columns: repeat(12, minmax(0, 1fr));
	gap: var(--w-gap);
	align-items: stretch;
}
.w-cell { min-width: 0; display: flex; flex-direction: column; }
.w-cell > * { flex: 1; }
@media (max-width: 539px) {
	.w-grid-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
	.w-cell[data-span] { grid-column: span 2 !important; }
	.w-cell[data-span="3"], .w-cell[data-span="4"] { grid-column: span 1 !important; }
}
@media (max-width: 359px) {
	.w-grid-row { grid-template-columns: 1fr; }
	.w-cell[data-span] { grid-column: span 1 !important; }
}

/* Cards & Frames */
.w-card {
	background: var(--w-surface);
	border: 1px solid var(--w-border);
	border-radius: var(--w-radius);
	box-shadow: var(--w-shadow);
	padding: var(--w-pad);
	display: flex;
	flex-direction: column;
	min-width: 0;
}
.w-card-head {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
	margin-bottom: 10px;
	min-width: 0;
}
.w-card-title {
	margin: 0;
	font-size: 12.5px;
	font-weight: 600;
	color: var(--w-muted);
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.w-plain { display: flex; flex-direction: column; gap: 6px; min-width: 0; }

/* Metrics / KPIs */
.w-metric-val {
	font-size: clamp(22px, 3.2vw, 28px);
	font-weight: 700;
	line-height: 1.1;
	letter-spacing: -0.025em;
	font-variant-numeric: tabular-nums;
	color: var(--w-fg);
}
.w-metric-sub { display: flex; align-items: center; gap: 6px; margin-top: 6px; font-size: 11.5px; flex-wrap: wrap; }
.w-delta { display: inline-flex; align-items: center; gap: 2px; font-weight: 600; font-variant-numeric: tabular-nums; }
.w-delta.up { color: var(--w-success); }
.w-delta.down { color: var(--w-danger-text); }
.w-delta.flat { color: var(--w-muted); }
.w-progress-wrap { display: flex; flex-direction: column; gap: 4px; margin-top: 8px; }
.w-progress-track { height: 6px; border-radius: 999px; background: var(--w-subtle); overflow: hidden; border: 1px solid var(--w-border); }
.w-progress-fill { height: 100%; border-radius: 999px; background: var(--w-primary); transition: width .3s ease; }

/* Filter bar */
.w-filter-bar {
	display: flex;
	flex-wrap: wrap;
	align-items: flex-end;
	gap: 8px 10px;
	padding: 8px 10px;
	background: var(--w-surface);
	border: 1px solid var(--w-border);
	border-radius: var(--w-radius);
}
.w-filter-field { display: flex; flex-direction: column; gap: 3px; min-width: 110px; }
.w-filter-label { font-size: 11px; font-weight: 600; color: var(--w-muted); }
.w-input, .w-select {
	font: inherit;
	font-size: 12.5px;
	padding: 5px 8px;
	border-radius: var(--w-radius-control);
	border: 1px solid var(--w-border-strong);
	background: var(--w-surface);
	color: var(--w-fg);
	min-height: 30px;
	outline: none;
}
.w-input:focus, .w-select:focus { border-color: var(--w-primary); box-shadow: 0 0 0 2px color-mix(in srgb, var(--w-primary) 18%, transparent); }
.w-active-chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.w-filter-chip {
	display: inline-flex;
	align-items: center;
	gap: 5px;
	padding: 2px 8px;
	border-radius: 999px;
	font-size: 11.5px;
	font-weight: 500;
	background: var(--w-soft);
	color: var(--w-soft-fg);
	border: 1px solid color-mix(in srgb, var(--w-primary) 24%, transparent);
	cursor: pointer;
}
.w-loading-bar {
	position: sticky;
	top: 0;
	height: 2px;
	background: var(--w-primary);
	border-radius: 999px;
	animation: w-pulse 1s ease-in-out infinite;
	margin: -6px 0 -4px;
}
@keyframes w-pulse { 0%, 100% { opacity: 0.35; } 50% { opacity: 1; } }

/* Chips, Badges, Avatars */
.w-chip {
	display: inline-flex;
	align-items: center;
	gap: 5px;
	padding: 1px 8px;
	border-radius: 999px;
	font-size: 11.5px;
	font-weight: 500;
	line-height: 1.5;
	border: 1px solid var(--c-border, var(--w-border));
	background: var(--c-bg, var(--w-subtle));
	color: var(--c-fg, var(--w-fg));
	white-space: nowrap;
	max-width: 100%;
	overflow: hidden;
	text-overflow: ellipsis;
}
.w-chip-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--c-dot, var(--w-primary)); flex-shrink: 0; }
.w-chips-wrap { display: inline-flex; flex-wrap: wrap; gap: 4px; align-items: center; }
.w-avatar {
	display: inline-flex;
	align-items: center;
	gap: 6px;
	white-space: nowrap;
}
.w-avatar-circle {
	width: 20px;
	height: 20px;
	border-radius: 50%;
	background: var(--w-soft);
	color: var(--w-soft-fg);
	font-size: 10px;
	font-weight: 700;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	flex-shrink: 0;
}
.w-pct-cell { display: inline-flex; align-items: center; gap: 6px; }
.w-pct-bar { width: 34px; height: 5px; border-radius: 999px; background: var(--w-subtle); border: 1px solid var(--w-border); overflow: hidden; flex-shrink: 0; }
.w-pct-fill { height: 100%; background: var(--w-primary); border-radius: 999px; }

/* Charts */
.w-chart-wrap { position: relative; width: 100%; }
.w-chart-svg { display: block; width: 100%; height: auto; overflow: visible; }
.w-tooltip {
	position: absolute;
	pointer-events: none;
	z-index: 30;
	background: var(--w-surface);
	color: var(--w-fg);
	border: 1px solid var(--w-border-strong);
	border-radius: var(--w-radius-control);
	box-shadow: var(--w-shadow-lg);
	padding: 7px 10px;
	font-size: 12px;
	min-width: 110px;
	max-width: 220px;
	opacity: 0;
	transition: opacity .1s ease;
}
.w-tooltip.show { opacity: 1; }
.w-tt-title { font-weight: 600; color: var(--w-fg); margin-bottom: 3px; font-size: 11.5px; }
.w-tt-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-variant-numeric: tabular-nums; }
.w-tt-key { display: inline-flex; align-items: center; gap: 5px; color: var(--w-muted); }
.w-tt-dot { width: 7px; height: 7px; border-radius: 2px; flex-shrink: 0; }
.w-tt-val { font-weight: 600; color: var(--w-fg); }
.w-legend { display: flex; flex-wrap: wrap; gap: 6px 12px; margin-top: 8px; padding: 0; list-style: none; }
.w-legend-btn {
	font: inherit;
	font-size: 11.5px;
	display: inline-flex;
	align-items: center;
	gap: 5px;
	padding: 2px 5px;
	border: 0;
	border-radius: 4px;
	background: transparent;
	color: var(--w-muted);
	cursor: pointer;
}
.w-legend-btn:hover { background: var(--w-hover); color: var(--w-fg); }
.w-legend-btn.off { opacity: 0.4; text-decoration: line-through; }
.w-pie-layout { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; justify-content: center; }
.w-pie-legend { display: flex; flex-direction: column; gap: 5px; flex: 1; min-width: 130px; max-height: 190px; overflow-y: auto; }
.w-pie-item {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
	font-size: 12px;
	padding: 3px 6px;
	border-radius: 5px;
	cursor: pointer;
	transition: opacity .15s, background .12s;
	border: 0;
	background: transparent;
	color: inherit;
	text-align: left;
	width: 100%;
	font-family: inherit;
}
.w-pie-item:hover { background: var(--w-hover); }
.w-pie-item.dim { opacity: 0.4; }
.w-funnel { display: flex; flex-direction: column; gap: 8px; }
.w-funnel-row { display: flex; flex-direction: column; gap: 3px; transition: opacity .15s; cursor: pointer; }
.w-funnel-row.dim { opacity: 0.4; }
.w-funnel-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; font-size: 12px; }
.w-funnel-track { height: 22px; background: var(--w-subtle); border-radius: var(--w-radius-control); overflow: hidden; }
.w-funnel-bar { height: 100%; border-radius: var(--w-radius-control); transition: width .25s ease; }

/* Tables & Pivot */
.w-table-scroll { overflow-x: auto; margin: 0 calc(var(--w-pad) * -1); padding: 0; }
.w-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.w-table th, .w-table td {
	padding: 7px 10px;
	border-bottom: 1px solid var(--w-border);
	text-align: left;
	vertical-align: middle;
}
.w-table th:first-child, .w-table td:first-child { padding-left: var(--w-pad); }
.w-table th:last-child, .w-table td:last-child { padding-right: var(--w-pad); }
.w-table th {
	font-size: 11px;
	font-weight: 600;
	color: var(--w-muted);
	white-space: nowrap;
	background: var(--w-subtle);
	user-select: none;
}
.w-table th.sortable { cursor: pointer; }
.w-table th.sortable:hover { color: var(--w-fg); background: var(--w-hover); }
.w-table th.num, .w-table td.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.w-nowrap { white-space: nowrap; }
.w-table tbody tr { transition: background .1s; }
.w-table tbody tr.clickable { cursor: pointer; }
.w-table tbody tr:hover { background: var(--w-hover); }
.w-table tbody tr.selected { background: var(--w-soft); }
.w-table tbody tr:last-child td { border-bottom: 0; }
.w-table tfoot td {
	border-top: 1px solid var(--w-border-strong);
	border-bottom: 0;
	background: var(--w-subtle);
	font-weight: 600;
	font-size: 12px;
}
.w-sticky-col { position: sticky; left: 0; background: var(--w-surface); z-index: 1; }
.w-table thead .w-sticky-col, .w-table tfoot .w-sticky-col { background: var(--w-subtle); }
.w-pivot-total { border-left: 1px solid var(--w-border); background: color-mix(in srgb, var(--w-subtle) 65%, transparent); font-weight: 600; }

/* List toolbar, cards, kanban board */
.w-list-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
.w-list-left { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.w-list-right { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.w-search { width: 155px; padding: 4px 8px; font-size: 12px; min-height: 27px; }
.w-seg {
	display: inline-flex;
	background: var(--w-subtle);
	border: 1px solid var(--w-border);
	border-radius: var(--w-radius-control);
	padding: 2px;
	gap: 1px;
}
.w-seg button {
	font: inherit;
	font-size: 11.5px;
	font-weight: 500;
	padding: 3px 8px;
	border: 0;
	border-radius: calc(var(--w-radius-control) - 2px);
	background: transparent;
	color: var(--w-muted);
	cursor: pointer;
	display: inline-flex;
	align-items: center;
	gap: 4px;
}
.w-seg button[aria-pressed="true"] { background: var(--w-surface); color: var(--w-fg); box-shadow: var(--w-shadow); font-weight: 600; }
.w-qfilters { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 8px; align-items: center; }
.w-qf-btn {
	font: inherit;
	font-size: 11.5px;
	font-weight: 500;
	padding: 2px 8px;
	border-radius: 999px;
	border: 1px solid var(--w-border);
	background: var(--w-surface);
	color: var(--w-muted);
	cursor: pointer;
	display: inline-flex;
	align-items: center;
	gap: 5px;
	transition: all .12s;
}
.w-qf-btn:hover { background: var(--w-hover); color: var(--w-fg); }
.w-qf-btn[aria-pressed="true"] { border-color: var(--c-dot, var(--w-primary)); background: var(--c-bg, var(--w-soft)); color: var(--c-fg, var(--w-soft-fg)); font-weight: 600; }

.w-cards-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 10px; }
.w-rec-card {
	text-align: left;
	font: inherit;
	background: var(--w-surface);
	border: 1px solid var(--w-border);
	border-radius: var(--w-radius);
	padding: 10px 12px;
	cursor: pointer;
	display: flex;
	flex-direction: column;
	gap: 6px;
	transition: border-color .12s, box-shadow .12s, transform .12s;
	color: var(--w-fg);
}
.w-rec-card:hover { border-color: var(--w-border-strong); box-shadow: var(--w-shadow); transform: translateY(-1px); }
.w-rec-card.selected { border-color: var(--w-primary); box-shadow: 0 0 0 2px color-mix(in srgb, var(--w-primary) 18%, transparent); }
.w-rec-card-title { font-size: 13px; font-weight: 600; line-height: 1.3; }
.w-rec-dl { margin: 0; display: flex; flex-direction: column; gap: 4px; }
.w-rec-dl-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; }
.w-rec-dl-row dt { color: var(--w-muted); flex-shrink: 0; }
.w-rec-dl-row dd { margin: 0; min-width: 0; text-align: right; overflow: hidden; text-overflow: ellipsis; }

.w-board { display: flex; gap: 10px; overflow-x: auto; padding-bottom: 4px; align-items: flex-start; }
.w-board-col {
	flex: 0 0 205px;
	background: var(--w-subtle);
	border: 1px solid var(--w-border);
	border-radius: var(--w-radius);
	padding: 8px;
	display: flex;
	flex-direction: column;
	gap: 7px;
}
.w-board-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 2px 2px 4px; }
.w-board-title { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; min-width: 0; }
.w-board-count { font-size: 11px; color: var(--w-muted); font-variant-numeric: tabular-nums; }
.w-board-agg { font-size: 11.5px; font-weight: 600; color: var(--w-muted); font-variant-numeric: tabular-nums; }

/* Inline Record Inspector */
.w-detail-grid { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 10px 14px; }
.w-detail-field { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.w-detail-label { font-size: 11px; font-weight: 600; color: var(--w-muted); }
.w-detail-val { font-size: 13px; color: var(--w-fg); word-break: break-word; }
.w-detail-banner {
	background: var(--w-subtle);
	border: 1px solid var(--w-border);
	border-radius: var(--w-radius);
	padding: 12px;
	display: flex;
	flex-direction: column;
	gap: 10px;
}
.w-detail-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
@media (max-width: 480px) {
	.w-detail-field { grid-column: span 12 !important; }
}

/* Markdown */
.w-md { display: flex; flex-direction: column; gap: 6px; font-size: 13.5px; line-height: 1.5; }
.w-md h1 { font-size: 18px; font-weight: 700; margin: 2px 0; letter-spacing: -0.02em; }
.w-md h2 { font-size: 15.5px; font-weight: 700; margin: 2px 0; letter-spacing: -0.015em; }
.w-md h3 { font-size: 14px; font-weight: 650; margin: 1px 0; }
.w-md h4 { font-size: 13px; font-weight: 600; margin: 1px 0; color: var(--w-muted); }
.w-md p { margin: 0; color: var(--w-fg); }
.w-md ul, .w-md ol { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 3px; }
.w-md blockquote { margin: 0; padding: 6px 10px; border-left: 3px solid var(--w-primary); background: var(--w-subtle); border-radius: 0 6px 6px 0; color: var(--w-muted); }
.w-md code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.88em; background: var(--w-subtle); padding: 1px 5px; border-radius: 4px; border: 1px solid var(--w-border); }
.w-md pre { margin: 0; padding: 8px 10px; background: var(--w-subtle); border: 1px solid var(--w-border); border-radius: var(--w-radius-control); overflow-x: auto; }
.w-md pre code { border: 0; padding: 0; background: transparent; }
.w-md hr { border: 0; border-top: 1px solid var(--w-border); margin: 4px 0; }

/* Callout, Actions, Tabs, Accordion, Form, Embed */
.w-callout {
	display: flex;
	align-items: flex-start;
	justify-content: space-between;
	gap: 12px;
	padding: 11px 14px;
	border-radius: var(--w-radius);
	border: 1px solid var(--w-border);
	border-left-width: 3px;
	background: var(--w-subtle);
	flex-wrap: wrap;
}
.w-callout[data-tone="info"] { border-left-color: #2ccdf5; background: color-mix(in srgb, #2ccdf5 8%, var(--w-surface)); }
.w-callout[data-tone="success"] { border-left-color: var(--w-success); background: var(--w-success-bg); }
.w-callout[data-tone="warning"] { border-left-color: var(--w-warning); background: var(--w-warning-bg); }
.w-callout[data-tone="danger"] { border-left-color: var(--w-danger); background: var(--w-danger-bg); }
.w-callout-body { display: flex; flex-direction: column; gap: 3px; flex: 1; min-width: 180px; }
.w-callout-title { font-weight: 600; font-size: 13px; }
.w-actions-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }

.w-tabs-list {
	display: flex;
	gap: 4px;
	border-bottom: 1px solid var(--w-border);
	margin-bottom: 12px;
	overflow-x: auto;
}
.w-tab-btn {
	font: inherit;
	font-size: 12.5px;
	font-weight: 500;
	padding: 7px 12px;
	border: 0;
	border-bottom: 2px solid transparent;
	background: transparent;
	color: var(--w-muted);
	cursor: pointer;
	white-space: nowrap;
}
.w-tab-btn:hover { color: var(--w-fg); }
.w-tab-btn[aria-selected="true"] { color: var(--w-accent-text); border-bottom-color: var(--w-primary); font-weight: 600; }
.w-nested-grid { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: var(--w-gap); }
@media (max-width: 539px) { .w-nested-grid { grid-template-columns: 1fr; } .w-nested-grid > .w-cell { grid-column: span 1 !important; } }

.w-acc { display: flex; flex-direction: column; gap: 8px; }
.w-acc-item { border: 1px solid var(--w-border); border-radius: var(--w-radius); background: var(--w-surface); overflow: hidden; }
.w-acc-btn {
	width: 100%;
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
	padding: 10px 14px;
	font: inherit;
	font-size: 13px;
	font-weight: 600;
	color: var(--w-fg);
	background: transparent;
	border: 0;
	cursor: pointer;
	text-align: left;
}
.w-acc-btn:hover { background: var(--w-hover); }
.w-acc-chev { transition: transform .15s; color: var(--w-muted); }
.w-acc-item[data-open="true"] .w-acc-chev { transform: rotate(180deg); }
.w-acc-body { padding: 0 14px 14px; }

.w-form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
@media (max-width: 480px) { .w-form-grid { grid-template-columns: 1fr; } }
.w-form-field { display: flex; flex-direction: column; gap: 4px; }
.w-form-field.full { grid-column: span 2; }
@media (max-width: 480px) { .w-form-field.full { grid-column: span 1; } }

.w-embed-card {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 12px;
	padding: 12px 14px;
	border-radius: var(--w-radius-control);
	background: var(--w-subtle);
	border: 1px dashed var(--w-border-strong);
	flex-wrap: wrap;
}
.w-from { color: var(--w-muted); text-decoration: line-through; margin-right: 6px; }
.w-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.w-empty { text-align: center; padding: 20px 12px; color: var(--w-muted); font-size: 12.5px; }

/* Lifecycle Stage Path */
.w-stages { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; padding: 6px 0 4px; }
.w-stage {
	font: inherit;
	font-size: 11.5px;
	font-weight: 500;
	display: inline-flex;
	align-items: center;
	gap: 5px;
	padding: 4px 10px;
	border-radius: 999px;
	border: 1px solid var(--w-border);
	background: var(--w-subtle);
	color: var(--w-muted);
}
.w-stage[data-state="done"] { background: var(--w-success-bg); border-color: color-mix(in srgb, var(--w-success) 30%, var(--w-border)); color: var(--w-success); }
.w-stage[data-state="current"] { background: var(--w-primary); border-color: var(--w-primary); color: var(--w-primary-fg); font-weight: 600; }
.w-stage.can-go { cursor: pointer; border-style: dashed; border-color: var(--w-primary); color: var(--w-accent-text); }
.w-stage.can-go:hover:not(:disabled) { background: var(--w-soft); }
.w-stage-sep { color: var(--w-faint); font-size: 11px; }

/* Calendar List Mode */
.w-cal-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
.w-cal-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); border: 1px solid var(--w-border); border-radius: var(--w-radius-control); overflow: hidden; }
.w-cal-dow { padding: 5px 4px; text-align: center; font-size: 10.5px; font-weight: 600; color: var(--w-muted); background: var(--w-subtle); border-bottom: 1px solid var(--w-border); }
.w-cal-day { min-height: 62px; padding: 4px; border-right: 1px solid var(--w-border); border-bottom: 1px solid var(--w-border); background: var(--w-surface); display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.w-cal-day:nth-child(7n) { border-right: 0; }
.w-cal-day.out { background: var(--w-subtle); opacity: 0.55; }
.w-cal-num { font-size: 10.5px; font-weight: 600; color: var(--w-muted); font-variant-numeric: tabular-nums; align-self: flex-end; padding: 0 3px; border-radius: 999px; }
.w-cal-day.today .w-cal-num { background: var(--w-primary); color: var(--w-primary-fg); }
.w-cal-ev {
	font: inherit;
	font-size: 10.5px;
	font-weight: 500;
	text-align: left;
	padding: 2px 5px;
	border: 0;
	border-radius: 4px;
	background: var(--w-soft);
	color: var(--w-soft-fg);
	cursor: pointer;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	width: 100%;
}
.w-cal-ev:hover { filter: brightness(0.95); }

/* Timeline / Gantt List Mode */
.w-tl { display: flex; flex-direction: column; gap: 4px; overflow-x: auto; }
.w-tl-head { display: grid; grid-template-columns: 140px 1fr; gap: 8px; padding-bottom: 4px; border-bottom: 1px solid var(--w-border); font-size: 10.5px; color: var(--w-muted); }
.w-tl-ticks { display: flex; justify-content: space-between; font-variant-numeric: tabular-nums; }
.w-tl-group { font-size: 11px; font-weight: 700; color: var(--w-muted); padding: 6px 0 2px; text-transform: uppercase; letter-spacing: 0.03em; }
.w-tl-row { display: grid; grid-template-columns: 140px 1fr; gap: 8px; align-items: center; padding: 4px 0; border-bottom: 1px solid color-mix(in srgb, var(--w-border) 55%, transparent); }
.w-tl-label { font-size: 12px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; text-align: left; border: 0; background: transparent; color: var(--w-fg); padding: 0; font-family: inherit; }
.w-tl-label:hover { color: var(--w-accent-text); text-decoration: underline; }
.w-tl-track { position: relative; height: 22px; background: var(--w-subtle); border-radius: 5px; overflow: hidden; }
.w-tl-bar { position: absolute; top: 3px; height: 16px; border-radius: 4px; background: var(--w-primary); cursor: pointer; border: 0; padding: 0 5px; color: var(--w-primary-fg); font-size: 10px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
.w-tl-bar:hover { filter: brightness(1.08); }
.w-tl-today { position: absolute; top: 0; bottom: 0; width: 1.5px; background: var(--w-danger); pointer-events: none; opacity: 0.7; }

/* Tree List Mode */
.w-tree-cell { display: inline-flex; align-items: center; gap: 4px; }
.w-tree-tog { border: 0; background: transparent; color: var(--w-muted); cursor: pointer; padding: 1px 4px; font-size: 11px; border-radius: 4px; }
.w-tree-tog:hover { background: var(--w-hover); color: var(--w-fg); }
.w-tree-sp { display: inline-block; width: 18px; }
`;

/**
 * Pure-DOM client helpers shared across widgets:
 * - App theme application (live light/dark switching)
 * - Semantic field cell rendering (`renderCell`)
 * - Safe Markdown renderer (`renderMarkdown`)
 * - Interactive inline SVG chart engine for all 10 chart kinds (`renderChart`)
 * - Interactive List component (`renderList`: Table, Cards, Kanban Board, Search, Sort, Quick Filters, Tabs, Inline Detail)
 * - Record Detail renderer (`renderRecordDetail`)
 */
export const WIDGET_STYLE_COMPACT = WIDGET_STYLE.replace(/\/\*[\s\S]*?\*\//g, '')
	.replace(/\s+/g, ' ')
	.replace(/\s*([{}:;,])\s*/g, '$1')
	.replace(/;}/g, '}')
	.trim();

export const WIDGET_CORE_JS = `
let activeTheme = null;
function currentScheme() {
	const t = document.documentElement.dataset.theme;
	if (t === "dark" || t === "light") return t;
	return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
function applyAppTheme(theme) {
	if (!theme) return;
	activeTheme = theme;
	const scheme = currentScheme();
	const vars = theme[scheme] || theme.light || {};
	for (const [k, v] of Object.entries(vars)) document.documentElement.style.setProperty(k, v);
}
function seriesPalette() {
	const s = currentScheme();
	if (activeTheme && activeTheme.series && activeTheme.series[s]) return activeTheme.series[s];
	return ["#2ccdf5", "#22d98a", "#ffc45e", "#ff5c8a", "#c978eb", "#14b8a6", "#84cc16", "#f97316", "#ec4899", "#6366f1"];
}
function chipPalette(name) {
	const s = currentScheme();
	if (activeTheme && activeTheme.chips && activeTheme.chips[s] && activeTheme.chips[s][name]) return activeTheme.chips[s][name];
	return null;
}
window.addEventListener("sharable:theme", () => { if (activeTheme) applyAppTheme(activeTheme); });

function svgEl(tag, attrs, ...kids) {
	const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
	for (const [k, v] of Object.entries(attrs || {})) if (v !== undefined && v !== null) n.setAttribute(k, String(v));
	for (const k of kids) if (k !== null && k !== undefined) n.append(typeof k === "string" ? document.createTextNode(k) : k);
	return n;
}

function extIcon() {
	return svgEl("svg", { width: 13, height: 13, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" },
		svgEl("path", { d: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" }),
		svgEl("polyline", { points: "15 3 21 3 21 9" }),
		svgEl("line", { x1: 10, y1: 14, x2: 21, y2: 3 })
	);
}

function actionLink(href, text, cls) {
	const a = el("a", { href, target: "_blank", rel: "noreferrer", class: cls || "w-link" }, text);
	if (cls && cls.includes("w-btn")) a.append(extIcon());
	a.addEventListener("click", (e) => { e.preventDefault(); app.openLink(href); });
	return a;
}

function applyChipStyle(node, colorName) {
	const c = chipPalette(colorName || "slate");
	if (!c) return;
	node.style.setProperty("--c-bg", c.bg);
	node.style.setProperty("--c-fg", c.fg);
	node.style.setProperty("--c-border", c.border);
	node.style.setProperty("--c-dot", c.dot);
}

function initialsOf(name) {
	const parts = String(name || "?").trim().split(/\\s+/);
	return (parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : (parts[0] || "?").slice(0, 2)).toUpperCase();
}

function fmtAxis(n, seriesMeta) {
	if (!Number.isFinite(n)) return "";
	const fmt = seriesMeta && seriesMeta.format;
	if (fmt === "percent") return (Math.abs(n) >= 100 ? Math.round(n) : Number(n.toFixed(1))) + "%";
	const abs = Math.abs(n);
	let num;
	if (abs >= 1e9) num = (n / 1e9).toFixed(abs >= 1e10 ? 0 : 1).replace(/\\.0$/, "") + "B";
	else if (abs >= 1e6) num = (n / 1e6).toFixed(abs >= 1e7 ? 0 : 1).replace(/\\.0$/, "") + "M";
	else if (abs >= 1e3) num = (n / 1e3).toFixed(abs >= 1e4 ? 0 : 1).replace(/\\.0$/, "") + "K";
	else num = Number.isInteger(n) ? String(n) : n.toFixed(1);
	if (fmt === "currency") {
		const sym = seriesMeta.currency === "EUR" ? "€" : seriesMeta.currency === "GBP" ? "£" : "$";
		return n < 0 ? "-" + sym + num.slice(1) : sym + num;
	}
	return num;
}

function renderCell(cell) {
	if (!cell || cell.empty) return el("span", { class: "w-faint" }, "—");
	if (!cell.segments || !cell.segments.length) return el("span", { class: cell.numeric ? "w-num" : "" }, cell.text);
	const wrap = el("span", { class: "w-chips-wrap" });
	for (const seg of cell.segments) {
		if (seg.presentation === "badge" || seg.presentation === "chip") {
			const chip = el("span", { class: "w-chip" }, el("span", { class: "w-chip-dot" }), seg.text);
			applyChipStyle(chip, seg.color);
			wrap.append(chip);
		} else if (seg.presentation === "avatar") {
			wrap.append(el("span", { class: "w-avatar" }, el("span", { class: "w-avatar-circle" }, initialsOf(seg.text)), el("span", {}, seg.text)));
		} else if (seg.presentation === "link" && seg.href) {
			const a = actionLink(seg.href, seg.text, "w-link");
			a.addEventListener("click", (e) => e.stopPropagation());
			wrap.append(a);
		} else if (seg.presentation === "masked") {
			wrap.append(el("span", { class: "w-chip" }, "🔒 " + seg.text));
		} else if (seg.value !== undefined) {
			const fill = el("span", { class: "w-pct-fill" });
			fill.style.width = Math.max(0, Math.min(100, seg.value)) + "%";
			wrap.append(el("span", { class: "w-pct-cell" }, el("span", { class: "w-pct-bar" }, fill), el("span", { class: "w-num" }, seg.text)));
		} else {
			wrap.append(el("span", { class: cell.numeric ? "w-num" : "" }, seg.text));
		}
	}
	return wrap;
}
`;

export const WIDGET_MARKDOWN_JS = `
/* Safe pure-DOM Markdown renderer */
function renderInlineMd(s) {
	const frag = document.createDocumentFragment();
	let i = 0, buf = "";
	const flush = () => { if (buf) { frag.append(document.createTextNode(buf)); buf = ""; } };
	while (i < s.length) {
		if (s[i] === "\`") {
			const end = s.indexOf("\`", i + 1);
			if (end > i + 1) { flush(); frag.append(el("code", {}, s.slice(i + 1, end))); i = end + 1; continue; }
		}
		if (s[i] === "*" && s[i + 1] === "*") {
			const end = s.indexOf("**", i + 2);
			if (end > i + 2) { flush(); frag.append(el("strong", {}, renderInlineMd(s.slice(i + 2, end)))); i = end + 2; continue; }
		}
		if (s[i] === "*" && s[i + 1] !== "*" && s[i + 1] !== " ") {
			const end = s.indexOf("*", i + 1);
			if (end > i + 1 && s[end - 1] !== " ") { flush(); frag.append(el("em", {}, renderInlineMd(s.slice(i + 1, end)))); i = end + 1; continue; }
		}
		if (s[i] === "[") {
			const mid = s.indexOf("](", i + 1);
			if (mid > i + 1) {
				const end = s.indexOf(")", mid + 2);
				if (end > mid + 2) {
					const label = s.slice(i + 1, mid), href = s.slice(mid + 2, end).trim();
					if (/^(https?:\\/\\/|mailto:)/i.test(href)) {
						flush(); frag.append(actionLink(href, label, "w-link")); i = end + 1; continue;
					}
				}
			}
		}
		buf += s[i++];
	}
	flush();
	return frag;
}

function renderMarkdown(text) {
	const root = el("div", { class: "w-md" });
	const lines = String(text || "").replace(/\\r\\n?/g, "\\n").split("\\n");
	let i = 0;
	while (i < lines.length) {
		const line = lines[i];
		if (!line.trim()) { i++; continue; }
		if (line.trim().startsWith("\`\`\`")) {
			const code = []; i++;
			while (i < lines.length && !lines[i].trim().startsWith("\`\`\`")) code.push(lines[i++]);
			if (i < lines.length) i++;
			root.append(el("pre", {}, el("code", {}, code.join("\\n"))));
			continue;
		}
		if (/^\\s*([-*_])\\1{2,}\\s*$/.test(line)) { root.append(el("hr")); i++; continue; }
		const hm = line.match(/^(#{1,4})\\s+(.+)$/);
		if (hm) { root.append(el("h" + hm[1].length, {}, renderInlineMd(hm[2].trim()))); i++; continue; }
		if (line.trim().startsWith(">")) {
			const ql = [];
			while (i < lines.length && lines[i].trim().startsWith(">")) ql.push(lines[i++].replace(/^\\s*>\\s?/, ""));
			root.append(el("blockquote", {}, renderInlineMd(ql.join(" "))));
			continue;
		}
		if (/^\\s*[-*+]\\s+/.test(line)) {
			const ul = el("ul");
			while (i < lines.length && /^\\s*[-*+]\\s+/.test(lines[i])) ul.append(el("li", {}, renderInlineMd(lines[i++].replace(/^\\s*[-*+]\\s+/, ""))));
			root.append(ul); continue;
		}
		if (/^\\s*\\d+[.)]\\s+/.test(line)) {
			const ol = el("ol");
			while (i < lines.length && /^\\s*\\d+[.)]\\s+/.test(lines[i])) ol.append(el("li", {}, renderInlineMd(lines[i++].replace(/^\\s*\\d+[.)]\\s+/, ""))));
			root.append(ol); continue;
		}
		// GFM pipe table
		if (line.includes("|") && i + 1 < lines.length && /^\\s*\\|?[\\s:-]+\\|[\\s|:-]+$/.test(lines[i + 1])) {
			const splitRow = (r) => r.trim().replace(/^\\|/, "").replace(/\\|$/, "").split("|").map((c) => c.trim());
			const headers = splitRow(line); i += 2;
			const tbody = el("tbody");
			while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
				tbody.append(el("tr", {}, ...splitRow(lines[i++]).map((c) => el("td", {}, renderInlineMd(c)))));
			}
			const t = el("table", { class: "w-table" }, el("thead", {}, el("tr", {}, ...headers.map((h) => el("th", {}, renderInlineMd(h))))), tbody);
			root.append(el("div", { class: "w-table-scroll" }, t));
			continue;
		}
		const para = [line]; i++;
		while (i < lines.length && lines[i].trim() && !/^(#{1,4}\\s|\\s*[-*+]\\s|\\s*\\d+[.)]\\s|\\s*>|\\s*\`\`\`|\\s*([-*_])\\1{2,}\\s*$)/.test(lines[i])) {
			para.push(lines[i++]);
		}
		root.append(el("p", {}, renderInlineMd(para.join(" "))));
	}
	return root;
}
`;

export const WIDGET_CHART_JS = `
function niceTicks(maxVal, count, intOnly) {
	if (maxVal <= 0) return [0, 1];
	const rough = maxVal / Math.max(1, count);
	const pow = Math.pow(10, Math.floor(Math.log10(rough)));
	const frac = rough / pow;
	let step = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 2.5 ? 2.5 : frac <= 5 ? 5 : 10;
	step *= pow;
	if (intOnly && step < 1) step = 1;
	const top = Math.ceil(maxVal / step) * step;
	const ticks = [];
	for (let v = 0; v <= top + step * 0.001; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
	return ticks;
}

/* Interactive SVG Chart Engine (all 10 Sharable chart kinds) */
function renderChart(b, ctx) {
	const wrap = el("div", { class: "w-chart-wrap" });
	const rows = b.rows || [];
	if (!rows.length) { wrap.append(el("div", { class: "w-empty" }, "Nothing to show yet.")); return wrap; }

	const series = b.series || [];
	const palette = seriesPalette();
	const hidden = new Set();
	const tip = el("div", { class: "w-tooltip" });
	const stage = el("div");
	const legendHost = el("div");
	wrap.append(stage, legendHost, tip);

	function showTip(evt, title, items) {
		tip.replaceChildren(el("div", { class: "w-tt-title" }, title));
		for (const it of items) {
			const dot = el("span", { class: "w-tt-dot" });
			dot.style.background = it.color;
			tip.append(el("div", { class: "w-tt-row" }, el("span", { class: "w-tt-key" }, dot, it.label), el("span", { class: "w-tt-val" }, it.value)));
		}
		tip.classList.add("show");
		const rect = wrap.getBoundingClientRect();
		let x = evt.clientX - rect.left + 12;
		let y = evt.clientY - rect.top - 12;
		const tw = tip.offsetWidth || 150, th = tip.offsetHeight || 48;
		if (x + tw > rect.width - 4) x = Math.max(4, evt.clientX - rect.left - tw - 12);
		if (y + th > rect.height) y = Math.max(4, rect.height - th - 4);
		if (y < 0) y = 4;
		tip.style.left = x + "px";
		tip.style.top = y + "px";
	}
	function hideTip() { tip.classList.remove("show"); }

	const onSelect = b.selectParam && ctx && ctx.onCrossFilter ? (raw) => ctx.onCrossFilter(b.selectParam, raw) : null;
	const selected = b.selectedValue || null;

	function draw() {
		stage.replaceChildren();
		legendHost.replaceChildren();
		const activeIdx = series.map((_, i) => i).filter((i) => !hidden.has(i));
		if (!activeIdx.length) activeIdx.push(0);
		const firstSeries = series[activeIdx[0]] || { format: "number", label: "" };

		if (b.chart === "funnel") {
			const sIdx = activeIdx[0];
			const maxV = Math.max(1, ...rows.map((r) => Math.abs(r.values[sIdx] || 0)));
			const list = el("div", { class: "w-funnel" });
			const rowEls = [];
			rows.forEach((r, i) => {
				const v = r.values[sIdx] || 0;
				const pct = Math.max(4, Math.round((Math.abs(v) / maxV) * 100));
				const prev = i > 0 ? rows[i - 1].values[sIdx] || 0 : 0;
				const conv = i > 0 && prev > 0 ? Math.round((v / prev) * 100) : null;
				const bar = el("div", { class: "w-funnel-bar" });
				bar.style.width = pct + "%";
				bar.style.background = palette[i % palette.length];
				const valSpan = el("span", { class: "w-num" }, el("strong", {}, r.formatted[sIdx] || String(v)));
				if (conv !== null) valSpan.append(el("span", { class: "w-muted", style: "margin-left:6px" }, conv + "%"));
				const rowEl = el("div", { class: "w-funnel-row" + (selected && r.rawX !== selected ? " dim" : "") },
					el("div", { class: "w-funnel-head" }, el("span", { style: "font-weight:500" }, r.x), valSpan),
					el("div", { class: "w-funnel-track" }, bar)
				);
				rowEl.addEventListener("mouseenter", () => rowEls.forEach((o, j) => o.classList.toggle("dim", j !== i)));
				rowEl.addEventListener("mouseleave", () => rowEls.forEach((o, j) => o.classList.toggle("dim", Boolean(selected && rows[j].rawX !== selected))));
				if (onSelect && r.rawX) rowEl.addEventListener("click", () => onSelect(r.rawX));
				rowEls.push(rowEl);
				list.append(rowEl);
			});
			stage.append(list);
			return;
		}

		if (b.chart === "pie" || b.chart === "donut") {
			const sIdx = activeIdx[0];
			const vals = rows.map((r) => Math.max(0, Number(r.values[sIdx] || 0)));
			const total = vals.reduce((a, c) => a + c, 0);
			const size = 186, cx = size / 2, cy = size / 2, outerR = 82, innerR = b.chart === "donut" ? 52 : 0;
			const svg = svgEl("svg", { viewBox: "0 0 " + size + " " + size, width: size, height: size, style: "flex-shrink:0;overflow:visible" });
			const slices = [];
			const legItems = [];
			let centerVal = null, centerLbl = null;
			const totalText = fmtAxis(total, firstSeries);
			if (b.chart === "donut") {
				centerVal = svgEl("text", { x: cx, y: cy + 2, "text-anchor": "middle", fill: "var(--w-fg)", "font-size": 17, "font-weight": 700, style: "font-variant-numeric:tabular-nums" }, totalText);
				centerLbl = svgEl("text", { x: cx, y: cy + 17, "text-anchor": "middle", fill: "var(--w-muted)", "font-size": 10.5 }, "Total");
				svg.append(centerVal, centerLbl);
			}
			const setHot = (idx) => {
				slices.forEach((s, j) => {
					const dim = (idx !== null && j !== idx) || (idx === null && selected && rows[j].rawX !== selected);
					s.setAttribute("fill-opacity", dim ? "0.32" : "1");
					s.setAttribute("transform", idx === j ? "scale(1.03)" : "");
				});
				legItems.forEach((li, j) => li.classList.toggle("dim", (idx !== null && j !== idx) || (idx === null && Boolean(selected && rows[j].rawX !== selected))));
				if (centerVal && centerLbl) {
					if (idx !== null) {
						centerVal.textContent = rows[idx].formatted[sIdx] || String(vals[idx]);
						centerLbl.textContent = rows[idx].x.length > 14 ? rows[idx].x.slice(0, 13) + "…" : rows[idx].x;
					} else { centerVal.textContent = totalText; centerLbl.textContent = "Total"; }
				}
			};
			let angle = -Math.PI / 2;
			const arc = (a0, a1, rOut, rIn) => {
				const large = a1 - a0 > Math.PI ? 1 : 0;
				const x0 = cx + rOut * Math.cos(a0), y0 = cy + rOut * Math.sin(a0);
				const x1 = cx + rOut * Math.cos(a1), y1 = cy + rOut * Math.sin(a1);
				if (rIn <= 0) return "M" + cx + "," + cy + " L" + x0 + "," + y0 + " A" + rOut + "," + rOut + " 0 " + large + ",1 " + x1 + "," + y1 + " Z";
				const x2 = cx + rIn * Math.cos(a1), y2 = cy + rIn * Math.sin(a1);
				const x3 = cx + rIn * Math.cos(a0), y3 = cy + rIn * Math.sin(a0);
				return "M" + x0 + "," + y0 + " A" + rOut + "," + rOut + " 0 " + large + ",1 " + x1 + "," + y1 + " L" + x2 + "," + y2 + " A" + rIn + "," + rIn + " 0 " + large + ",0 " + x3 + "," + y3 + " Z";
			};
			const leg = el("div", { class: "w-pie-legend" });
			rows.forEach((r, i) => {
				const v = vals[i];
				const frac = total > 0 ? v / total : 0;
				const sweep = frac >= 0.9999 ? Math.PI * 1.9999 : frac * Math.PI * 2;
				const col = palette[i % palette.length];
				const path = svgEl("path", {
					d: arc(angle, angle + Math.max(0.01, sweep), outerR, innerR),
					fill: col,
					stroke: "var(--w-surface)",
					"stroke-width": 2,
					"fill-opacity": selected && r.rawX !== selected ? "0.32" : "1",
					style: "transform-origin:" + cx + "px " + cy + "px;transition:transform .15s,fill-opacity .15s" + (onSelect ? ";cursor:pointer" : "")
				});
				angle += sweep;
				const pctStr = total > 0 ? Math.round(frac * 100) + "%" : "0%";
				path.addEventListener("mousemove", (e) => { setHot(i); showTip(e, r.x, [{ color: col, label: firstSeries.label || "Value", value: (r.formatted[sIdx] || v) + " (" + pctStr + ")" }]); });
				path.addEventListener("mouseleave", () => { setHot(null); hideTip(); });
				if (onSelect && r.rawX) path.addEventListener("click", () => onSelect(r.rawX));
				slices.push(path);
				svg.append(path);
				const dot = el("span", { class: "w-tt-dot" }); dot.style.background = col;
				const item = el("button", { type: "button", class: "w-pie-item" + (selected && r.rawX !== selected ? " dim" : "") },
					el("span", { style: "display:inline-flex;align-items:center;gap:6px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" }, dot, r.x),
					el("span", { class: "w-num", style: "font-weight:600;flex-shrink:0" }, (r.formatted[sIdx] || v) + " · " + pctStr)
				);
				item.addEventListener("mouseenter", () => setHot(i));
				item.addEventListener("mouseleave", () => setHot(null));
				if (onSelect && r.rawX) item.addEventListener("click", () => onSelect(r.rawX));
				legItems.push(item);
				leg.append(item);
			});
			stage.append(el("div", { class: "w-pie-layout" }, svg, leg));
			return;
		}

		// Cartesian charts: bar, horizontalBar, stackedBar, line, area, scatter, combo
		if (b.chart === "horizontalBar") {
			const W = 440, rowH = Math.max(26, Math.min(34, Math.floor(215 / Math.max(rows.length, 1))));
			const padL = 104, padR = 56, padT = 8, padB = 26;
			const plotW = W - padL - padR, plotH = rows.length * rowH;
			const H = padT + plotH + padB;
			const maxV = Math.max(0, ...rows.flatMap((r) => activeIdx.map((s) => r.values[s] || 0)), b.referenceLine ? b.referenceLine.value : 0);
			const ticks = niceTicks(maxV, 4, b.countsOnly);
			const top = ticks[ticks.length - 1] || 1;
			const sx = (v) => padL + (Math.max(0, v) / top) * plotW;
			const svg = svgEl("svg", { viewBox: "0 0 " + W + " " + H, class: "w-chart-svg" });
			for (const t of ticks) {
				const x = sx(t);
				svg.append(svgEl("line", { x1: x, y1: padT, x2: x, y2: padT + plotH, stroke: "var(--w-border)", "stroke-dasharray": "3 3" }));
				svg.append(svgEl("text", { x, y: H - 6, "text-anchor": "middle", fill: "var(--w-muted)", "font-size": 11.5 }, fmtAxis(t, firstSeries)));
			}
			const barGroupH = Math.min(22, rowH - 6);
			const barH = Math.max(5, barGroupH / activeIdx.length);
			rows.forEach((r, ri) => {
				const yc = padT + ri * rowH + rowH / 2;
				const lbl = r.x.length > 14 ? r.x.slice(0, 13) + "…" : r.x;
				svg.append(svgEl("text", { x: padL - 8, y: yc + 4, "text-anchor": "end", fill: "var(--w-fg)", "font-size": 12 }, lbl));
				const dim = selected && r.rawX !== selected;
				activeIdx.forEach((sIdx, si) => {
					const v = r.values[sIdx] || 0;
					const bw = Math.max(2, sx(v) - padL);
					const y = yc - barGroupH / 2 + si * barH;
					const col = palette[sIdx % palette.length];
					const rect = svgEl("rect", {
						x: padL, y, width: bw, height: Math.max(4, barH - 1), rx: 4, fill: col,
						"fill-opacity": dim ? "0.3" : "0.94",
						style: "transition:fill-opacity .12s" + (onSelect ? ";cursor:pointer" : "")
					});
					rect.addEventListener("mousemove", (e) => {
						rect.setAttribute("fill-opacity", "1");
						showTip(e, r.x, activeIdx.map((k) => ({ color: palette[k % palette.length], label: series[k].label, value: r.formatted[k] })));
					});
					rect.addEventListener("mouseleave", () => { rect.setAttribute("fill-opacity", dim ? "0.3" : "0.94"); hideTip(); });
					if (onSelect && r.rawX) rect.addEventListener("click", () => onSelect(r.rawX));
					svg.append(rect);
					if (activeIdx.length === 1) {
						svg.append(svgEl("text", { x: padL + bw + 6, y: yc + 4, fill: "var(--w-muted)", "font-size": 11.5, style: "font-variant-numeric:tabular-nums" }, r.formatted[sIdx]));
					}
				});
			});
			if (b.referenceLine) {
				const rx = sx(b.referenceLine.value);
				svg.append(svgEl("line", { x1: rx, y1: padT, x2: rx, y2: padT + plotH, stroke: "var(--w-muted)", "stroke-dasharray": "4 4", "stroke-width": 1.5 }));
				if (b.referenceLine.label) svg.append(svgEl("text", { x: rx + 4, y: padT + 11, fill: "var(--w-muted)", "font-size": 11 }, b.referenceLine.label));
			}
			stage.append(svg);
		} else {
			const W = 420, H = 205, padL = 50, padR = 10, padT = 12, padB = rows.length > 6 ? 38 : 28;
			const plotW = W - padL - padR, plotH = H - padT - padB;
			let maxV = 0;
			if (b.chart === "stackedBar") {
				maxV = Math.max(0, ...rows.map((r) => activeIdx.reduce((sum, s) => sum + Math.max(0, r.values[s] || 0), 0)));
			} else {
				maxV = Math.max(0, ...rows.flatMap((r) => activeIdx.map((s) => r.values[s] || 0)));
			}
			if (b.referenceLine) maxV = Math.max(maxV, b.referenceLine.value);
			const ticks = niceTicks(maxV, 4, b.countsOnly);
			const top = ticks[ticks.length - 1] || 1;
			const sy = (v) => padT + plotH - (Math.max(0, v) / top) * plotH;
			const stepW = plotW / Math.max(rows.length, 1);
			const xCenter = (i) => (b.chart === "line" || b.chart === "area") && rows.length > 1 ? padL + (i / (rows.length - 1)) * plotW : padL + (i + 0.5) * stepW;
			const svg = svgEl("svg", { viewBox: "0 0 " + W + " " + H, class: "w-chart-svg" });
			const defs = svgEl("defs");
			svg.append(defs);

			for (const t of ticks) {
				const y = sy(t);
				svg.append(svgEl("line", { x1: padL, y1: y, x2: W - padR, y2: y, stroke: "var(--w-border)", "stroke-dasharray": t === 0 ? "" : "3 3" }));
				svg.append(svgEl("text", { x: padL - 7, y: y + 4, "text-anchor": "end", fill: "var(--w-muted)", "font-size": 11.5, style: "font-variant-numeric:tabular-nums" }, fmtAxis(t, firstSeries)));
			}

			// X-axis labels
			const maxLabels = Math.max(2, Math.floor(plotW / 52));
			const skip = Math.max(1, Math.ceil(rows.length / maxLabels));
			rows.forEach((r, i) => {
				if (i % skip !== 0 && i !== rows.length - 1) return;
				const xc = xCenter(i);
				const lbl = r.x.length > 12 ? r.x.slice(0, 11) + "…" : r.x;
				svg.append(svgEl("text", { x: xc, y: padT + plotH + 17, "text-anchor": "middle", fill: "var(--w-muted)", "font-size": 11.5 }, lbl));
			});

			if (b.chart === "bar" || b.chart === "stackedBar" || b.chart === "combo") {
				const barSeries = b.chart === "combo" ? [activeIdx[0]] : activeIdx;
				const catW = Math.min(52, stepW * 0.68);
				const singleW = b.chart === "stackedBar" ? catW : Math.max(6, (catW - (barSeries.length - 1) * 3) / barSeries.length);
				rows.forEach((r, ri) => {
					const xc = xCenter(ri);
					const dim = selected && r.rawX !== selected;
					let stackY = 0;
					barSeries.forEach((sIdx, si) => {
						const v = Math.max(0, r.values[sIdx] || 0);
						const bh = Math.max(v > 0 ? 2 : 0, (v / top) * plotH);
						const y = b.chart === "stackedBar" ? sy(stackY + v) : sy(v);
						if (b.chart === "stackedBar") stackY += v;
						const x = b.chart === "stackedBar" ? xc - catW / 2 : xc - catW / 2 + si * (singleW + 3);
						const col = palette[sIdx % palette.length];
						const isTop = b.chart !== "stackedBar" || si === barSeries.length - 1;
						const rect = svgEl("rect", {
							x, y, width: singleW, height: bh, rx: isTop ? 4 : 0, fill: col,
							"fill-opacity": dim ? "0.3" : "0.93",
							style: "transition:fill-opacity .12s" + (onSelect ? ";cursor:pointer" : "")
						});
						rect.addEventListener("mousemove", (e) => {
							rect.setAttribute("fill-opacity", "1");
							const items = activeIdx.map((k) => ({ color: palette[k % palette.length], label: series[k].label, value: r.formatted[k] }));
							if (b.chart === "stackedBar" && activeIdx.length > 1) {
								const sum = activeIdx.reduce((a, k) => a + (r.values[k] || 0), 0);
								items.push({ color: "var(--w-muted)", label: "Total", value: fmtAxis(sum, firstSeries) });
							}
							showTip(e, r.x, items);
						});
						rect.addEventListener("mouseleave", () => { rect.setAttribute("fill-opacity", dim ? "0.3" : "0.93"); hideTip(); });
						if (onSelect && r.rawX) rect.addEventListener("click", () => onSelect(r.rawX));
						svg.append(rect);
					});
				});
			}

			if (b.chart === "line" || b.chart === "area" || (b.chart === "combo" && activeIdx.length > 1)) {
				const lineSeries = b.chart === "combo" ? activeIdx.slice(1) : activeIdx;
				lineSeries.forEach((sIdx) => {
					const col = palette[sIdx % palette.length];
					const pts = rows.map((r, i) => [xCenter(i), sy(r.values[sIdx] || 0)]);
					const dLine = pts.map((p, i) => (i === 0 ? "M" : "L") + p[0].toFixed(1) + "," + p[1].toFixed(1)).join(" ");
					if (b.chart === "area" && pts.length) {
						const gid = "g" + Math.random().toString(36).slice(2, 7);
						const lg = svgEl("linearGradient", { id: gid, x1: "0", y1: "0", x2: "0", y2: "1" },
							svgEl("stop", { offset: "0%", "stop-color": col, "stop-opacity": 0.28 }),
							svgEl("stop", { offset: "100%", "stop-color": col, "stop-opacity": 0.02 })
						);
						defs.append(lg);
						const base = padT + plotH;
						const dArea = dLine + " L" + pts[pts.length - 1][0].toFixed(1) + "," + base + " L" + pts[0][0].toFixed(1) + "," + base + " Z";
						svg.append(svgEl("path", { d: dArea, fill: "url(#" + gid + ")" }));
					}
					svg.append(svgEl("path", { d: dLine, fill: "none", stroke: col, "stroke-width": 2.25, "stroke-linejoin": "round", "stroke-linecap": "round" }));
					pts.forEach((p, i) => {
						const dot = svgEl("circle", { cx: p[0], cy: p[1], r: rows.length <= 16 ? 3.5 : 2.5, fill: col, stroke: "var(--w-surface)", "stroke-width": 1.5 });
						svg.append(dot);
					});
				});
				// Hover crosshair overlay for crisp tooltip tracking
				const cross = svgEl("line", { x1: 0, y1: padT, x2: 0, y2: padT + plotH, stroke: "var(--w-border-strong)", "stroke-dasharray": "3 3", visibility: "hidden" });
				svg.append(cross);
				rows.forEach((r, i) => {
					const xc = xCenter(i);
					const hitW = rows.length > 1 ? plotW / rows.length : plotW;
					const hit = svgEl("rect", { x: Math.max(padL, xc - hitW / 2), y: padT, width: hitW, height: plotH, fill: "transparent", style: onSelect ? "cursor:pointer" : "" });
					hit.addEventListener("mousemove", (e) => {
						cross.setAttribute("x1", xc); cross.setAttribute("x2", xc); cross.setAttribute("visibility", "visible");
						showTip(e, r.x, activeIdx.map((k) => ({ color: palette[k % palette.length], label: series[k].label, value: r.formatted[k] })));
					});
					hit.addEventListener("mouseleave", () => { cross.setAttribute("visibility", "hidden"); hideTip(); });
					if (onSelect && r.rawX) hit.addEventListener("click", () => onSelect(r.rawX));
					svg.append(hit);
				});
			}

			if (b.chart === "scatter") {
				activeIdx.forEach((sIdx) => {
					const col = palette[sIdx % palette.length];
					rows.forEach((r, i) => {
						const cx = xCenter(i), cy = sy(r.values[sIdx] || 0);
						const c = svgEl("circle", { cx, cy, r: 5.5, fill: col, "fill-opacity": 0.85, stroke: "var(--w-surface)", "stroke-width": 1.5, style: "transition:r .1s" });
						c.addEventListener("mousemove", (e) => { c.setAttribute("r", "7.5"); showTip(e, r.x, [{ color: col, label: series[sIdx].label, value: r.formatted[sIdx] }]); });
						c.addEventListener("mouseleave", () => { c.setAttribute("r", "5.5"); hideTip(); });
						svg.append(c);
					});
				});
			}

			if (b.referenceLine) {
				const ry = sy(b.referenceLine.value);
				svg.append(svgEl("line", { x1: padL, y1: ry, x2: W - padR, y2: ry, stroke: "var(--w-muted)", "stroke-dasharray": "4 4", "stroke-width": 1.5 }));
				if (b.referenceLine.label) {
					svg.append(svgEl("text", { x: W - padR - 4, y: ry - 5, "text-anchor": "end", fill: "var(--w-muted)", "font-size": 10.5 }, b.referenceLine.label + " (" + b.referenceLine.formatted + ")"));
				}
			}
			stage.append(svg);
		}

		if (series.length > 1) {
			const ul = el("ul", { class: "w-legend" });
			series.forEach((s, i) => {
				const dot = el("span", { class: "w-tt-dot" }); dot.style.background = palette[i % palette.length];
				const btn = el("button", { type: "button", class: "w-legend-btn" + (hidden.has(i) ? " off" : "") }, dot, s.label);
				btn.addEventListener("click", () => {
					if (hidden.has(i)) hidden.delete(i);
					else if (hidden.size < series.length - 1) hidden.add(i);
					draw();
				});
				ul.append(el("li", {}, btn));
			});
			legendHost.append(ul);
		}
	}

	draw();
	return wrap;
}

function renderChartDataTable(b) {
	const t = el("table", { class: "w-table" });
	t.append(el("thead", {}, el("tr", {}, el("th", {}, b.xLabel || "Category"), ...(b.series || []).map((s) => el("th", { class: "num" }, s.label)))));
	const body = el("tbody");
	for (const r of b.rows || []) {
		body.append(el("tr", {}, el("td", {}, r.x), ...(r.formatted || []).map((f) => el("td", { class: "num" }, f))));
	}
	t.append(body);
	return el("div", { class: "w-table-scroll" }, t);
}
`;

export const WIDGET_DETAIL_JS = `
/* Record Detail renderer (used in record-detail widget, detail blocks, and inline list peek) */
function renderRecordDetail(d, opts) {
	const o = opts || {};
	const box = el("div", { class: o.inline ? "w-detail-banner" : "w-card" });
	const badges = el("div", { class: "w-chips-wrap" });
	for (const b of d.headerBadges || []) badges.append(renderCell(b));
	const left = el("div", { style: "min-width:0;display:flex;flex-direction:column;gap:4px" },
		el("div", { class: "w-muted" }, d.recordTypeLabel || ""),
		el("div", { style: "font-size:15px;font-weight:700;line-height:1.25" }, d.title || "Record"),
		badges.childElementCount ? badges : null
	);
	const right = el("div", { class: "w-row" });
	if (o.onClose) {
		const back = el("button", { type: "button", class: "w-btn sm" }, "← Back");
		back.addEventListener("click", o.onClose);
		right.append(back);
	}
	if (d.link && !o.hideLink) right.append(actionLink(d.link, "Open in app", "w-btn sm"));
	box.append(el("div", { class: "w-detail-head" }, left, right));

	if (d.lifecycle && d.lifecycle.steps && d.lifecycle.steps.length) {
		const bar = el("div", { class: "w-stages", role: "list", "aria-label": "Lifecycle stages" });
		const statusNote = el("div", { class: "w-muted" });
		d.lifecycle.steps.forEach((step, idx) => {
			if (idx > 0) bar.append(el("span", { class: "w-stage-sep", "aria-hidden": "true" }, "›"));
			const canClick = Boolean(step.canTransition && o.onTransition);
			const prefix = step.state === "done" ? "✓ " : step.requiresApproval ? "🛡 " : "";
			const node = el(canClick ? "button" : "span", {
				...(canClick ? { type: "button", title: step.transitionLabel || ("Move to " + step.label) } : {}),
				class: "w-stage" + (canClick ? " can-go" : ""),
				"data-state": step.state,
			}, prefix + step.label);
			if (canClick) {
				node.addEventListener("click", () => o.onTransition(d.lifecycle.field, step.value, statusNote, bar));
			}
			bar.append(node);
		});
		box.append(bar, statusNote);
	}

	const sections = d.sections && d.sections.length ? d.sections : [{
		fields: (d.detail || d.fields || []).map((f) => ({
			label: f.label,
			cell: f.cell || { text: shown(f.value), empty: f.value === null || f.value === undefined || f.value === "" },
			span: 6,
		})),
	}];
	for (const sec of sections) {
		if (sec.label) box.append(el("div", { class: "w-card-title", style: "margin-top:6px" }, sec.label));
		const grid = el("div", { class: "w-detail-grid" });
		for (const f of sec.fields || []) {
			const cell = el("div", { class: "w-detail-field" }, el("span", { class: "w-detail-label" }, f.label), el("div", { class: "w-detail-val" }, renderCell(f.cell)));
			cell.style.gridColumn = "span " + Math.max(1, Math.min(12, f.span || 6));
			grid.append(cell);
		}
		box.append(grid);
	}
	return box;
}
`;

export const WIDGET_LIST_JS = `
/* Interactive List component (Table, Cards, Kanban Board, Tabs, Search, Quick Filters, Sort, Totals, Inline Peek) */
function renderList(list, ctx) {
	const card = el("div", { class: "w-card" });
	let mode = list.defaultMode || "table";
	let tab = 0;
	let search = "";
	let sortCol = null;
	let sortDir = 1;
	const qfActive = {};
	let inspecting = null;
	let calDate = null;
	const treeCollapsed = new Set();
	const selectedId = list.selectedValue || null;

	const content = el("div");
	const head = el("div", { class: "w-list-toolbar" });
	const qfHost = el("div");
	card.append(head, qfHost, content);

	function highlightBg(colorName) {
		if (!colorName) return null;
		const c = chipPalette(colorName);
		return c ? { dot: c.dot, bg: c.bg } : null;
	}

	function filteredItems() {
		let rows = list.items || [];
		if (tab > 0) rows = rows.filter((r) => (r.tabs || []).includes(tab));
		for (const [f, val] of Object.entries(qfActive)) {
			if (val !== null && val !== undefined) rows = rows.filter((r) => String(r.raw[f]) === String(val));
		}
		if (search.trim()) {
			const q = search.trim().toLowerCase();
			rows = rows.filter((r) => r.title.toLowerCase().includes(q) || Object.values(r.cells || {}).some((c) => c && c.text && c.text.toLowerCase().includes(q)));
		}
		if (sortCol) {
			rows = [...rows].sort((a, b) => {
				const va = a.raw[sortCol], vb = b.raw[sortCol];
				if (va === vb) return 0;
				if (va === null || va === undefined) return 1;
				if (vb === null || vb === undefined) return -1;
				if (typeof va === "number" && typeof vb === "number") return (va - vb) * sortDir;
				return String(va).localeCompare(String(vb), undefined, { numeric: true }) * sortDir;
			});
		}
		return rows;
	}

	function handleRowClick(row) {
		if (list.selectParam && ctx && ctx.onSelectRow) {
			ctx.onSelectRow(list.selectParam, row, list);
			return;
		}
		inspecting = row;
		drawBody();
	}

	function drawHeader(shownCount) {
		head.replaceChildren();
		const countText = shownCount === list.total ? String(list.total) : shownCount + " of " + list.total;
		const left = el("div", { class: "w-list-left" },
			el("h2", { class: "w-card-title" }, list.title || "Records"),
			el("span", { class: "w-pill w-num" }, countText)
		);
		if (list.tabs && list.tabs.length > 1) {
			const seg = el("div", { class: "w-seg", role: "tablist" });
			list.tabs.forEach((t, i) => {
				const btn = el("button", { type: "button", "aria-pressed": String(tab === i) }, t.label, el("span", { class: "w-faint w-num" }, String(t.count)));
				btn.addEventListener("click", () => { tab = i; inspecting = null; drawAll(); });
				seg.append(btn);
			});
			left.append(seg);
		}
		const right = el("div", { class: "w-list-right" });
		if ((list.items || []).length >= 4 || search) {
			const inp = el("input", { class: "w-input w-search", type: "search", placeholder: "Search…", value: search, "aria-label": "Search " + (list.title || "list") });
			inp.addEventListener("input", () => { search = inp.value; drawBody(); });
			right.append(inp);
		}
		if (list.modes && list.modes.length > 1) {
			const labels = { table: "Table", cards: "Cards", board: "Board", calendar: "Calendar", timeline: "Timeline", tree: "Tree" };
			const seg = el("div", { class: "w-seg" });
			for (const m of list.modes) {
				if (!labels[m]) continue;
				const btn = el("button", { type: "button", "aria-pressed": String(mode === m) }, labels[m]);
				btn.addEventListener("click", () => { mode = m; inspecting = null; drawAll(); });
				seg.append(btn);
			}
			right.append(seg);
		}
		head.append(left, right);
	}

	function drawQuickFilters() {
		qfHost.replaceChildren();
		if (!list.quickFilters || !list.quickFilters.length) return;
		const bar = el("div", { class: "w-qfilters" });
		for (const qf of list.quickFilters) {
			bar.append(el("span", { class: "w-faint", style: "margin-right:2px" }, qf.label + ":"));
			for (const o of qf.options) {
				const active = qfActive[qf.field] === o.value;
				const btn = el("button", { type: "button", class: "w-qf-btn", "aria-pressed": String(active) }, el("span", { class: "w-chip-dot" }), o.label);
				applyChipStyle(btn, o.color);
				btn.addEventListener("click", () => { qfActive[qf.field] = active ? null : o.value; drawAll(); });
				bar.append(btn);
			}
		}
		qfHost.append(bar);
	}

	function drawBody() {
		content.replaceChildren();
		const rows = filteredItems();
		const badge = head.querySelector(".w-pill");
		if (badge) badge.textContent = rows.length === list.total ? String(list.total) : rows.length + " of " + list.total;

		if (inspecting) {
			content.append(renderRecordDetail({
				title: inspecting.title,
				recordTypeLabel: list.recordTypeLabel,
				detail: inspecting.detail,
				link: list.link,
			}, { inline: true, onClose: () => { inspecting = null; drawBody(); } }));
			return;
		}

		if (!rows.length) {
			const emptyTitle = (list.emptyState && list.emptyState.title) || "No matching records";
			const emptyDesc = list.emptyState && list.emptyState.description;
			content.append(el("div", { class: "w-empty" }, el("div", { style: "font-weight:600;color:var(--w-fg)" }, emptyTitle), emptyDesc ? el("div", { class: "w-muted", style: "margin-top:2px" }, emptyDesc) : null));
			return;
		}

		if (mode === "board" && list.board) {
			const board = el("div", { class: "w-board" });
			const cols = list.board.columns || [];
			for (const col of cols) {
				const colRows = rows.filter((r) => String(r.raw[list.board.groupField] ?? "") === col.value);
				const colEl = el("div", { class: "w-board-col" });
				const dot = el("span", { class: "w-chip-dot" });
				applyChipStyle(dot, col.color);
				let aggText = "";
				if (list.board.aggregate && colRows.length) {
					const ag = list.board.aggregate;
					const nums = colRows.map((r) => r.raw[ag.field]).filter((v) => typeof v === "number");
					if (nums.length) {
						let v = ag.fn === "sum" ? nums.reduce((a, b) => a + b, 0) : ag.fn === "avg" ? nums.reduce((a, b) => a + b, 0) / nums.length : ag.fn === "min" ? Math.min(...nums) : Math.max(...nums);
						aggText = fmtAxis(v, ag);
					}
				}
				const overWip = col.wipLimit && colRows.length > col.wipLimit;
				colEl.append(el("div", { class: "w-board-head" },
					el("span", { class: "w-board-title" }, dot, el("span", {}, col.label), el("span", { class: "w-board-count", style: overWip ? "color:var(--w-danger-text);font-weight:700" : "" }, String(colRows.length) + (col.wipLimit ? "/" + col.wipLimit : ""))),
					aggText ? el("span", { class: "w-board-agg" }, aggText) : null
				));
				const cardCols = (list.columns || []).filter((c) => c.field !== list.board.groupField).slice(0, 4);
				for (const r of colRows) {
					const dl = el("dl", { class: "w-rec-dl" });
					for (const c of cardCols) {
						if (r.cells[c.field] && !r.cells[c.field].empty && r.cells[c.field].text !== r.title) {
							dl.append(el("div", { class: "w-rec-dl-row" }, el("dt", {}, c.label), el("dd", {}, renderCell(r.cells[c.field]))));
						}
					}
					const btn = el("button", { type: "button", class: "w-rec-card" + (selectedId === r.id ? " selected" : "") }, el("div", { class: "w-rec-card-title" }, r.title), dl.childElementCount ? dl : null);
					const hi = highlightBg(r.highlightColor);
					if (hi) btn.style.boxShadow = "inset 3px 0 0 " + hi.dot;
					btn.addEventListener("click", () => handleRowClick(r));
					colEl.append(btn);
				}
				if (!colRows.length) colEl.append(el("div", { class: "w-faint", style: "padding:8px 4px;text-align:center" }, "Empty"));
				board.append(colEl);
			}
			content.append(board);
			return;
		}

		if (mode === "cards") {
			const grid = el("div", { class: "w-cards-grid" });
			const cardCols = (list.columns || []).slice(0, 5);
			for (const r of rows) {
				const dl = el("dl", { class: "w-rec-dl" });
				for (const c of cardCols) {
					if (r.cells[c.field] && r.cells[c.field].text !== r.title) {
						dl.append(el("div", { class: "w-rec-dl-row" }, el("dt", {}, c.label), el("dd", {}, renderCell(r.cells[c.field]))));
					}
				}
				const btn = el("button", { type: "button", class: "w-rec-card" + (selectedId === r.id ? " selected" : "") }, el("div", { class: "w-rec-card-title" }, r.title), dl);
				const hi = highlightBg(r.highlightColor);
				if (hi) btn.style.boxShadow = "inset 3px 0 0 " + hi.dot;
				btn.addEventListener("click", () => handleRowClick(r));
				grid.append(btn);
			}
			content.append(grid);
			return;
		}

		if (mode === "calendar" && list.calendar) {
			const sf = list.calendar.startField;
			const dayKey = (raw) => (typeof raw === "string" && /^\\d{4}-\\d{2}-\\d{2}/.test(raw) ? raw.slice(0, 10) : null);
			const byDay = new Map();
			let firstDate = null;
			for (const r of rows) {
				const dk = dayKey(r.raw[sf]);
				if (!dk) continue;
				if (!firstDate) firstDate = dk;
				const arr = byDay.get(dk) || [];
				arr.push(r);
				byDay.set(dk, arr);
			}
			if (!calDate) {
				const seed = firstDate ? new Date(firstDate + "T00:00:00Z") : new Date();
				calDate = new Date(Date.UTC(seed.getUTCFullYear(), seed.getUTCMonth(), 1));
			}
			const y = calDate.getUTCFullYear(), m = calDate.getUTCMonth();
			const title = calDate.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
			const prev = el("button", { type: "button", class: "w-btn sm" }, "←");
			const todayBtn = el("button", { type: "button", class: "w-btn sm" }, "Today");
			const next = el("button", { type: "button", class: "w-btn sm" }, "→");
			prev.addEventListener("click", () => { calDate = new Date(Date.UTC(y, m - 1, 1)); drawBody(); });
			next.addEventListener("click", () => { calDate = new Date(Date.UTC(y, m + 1, 1)); drawBody(); });
			todayBtn.addEventListener("click", () => { const n = new Date(); calDate = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), 1)); drawBody(); });
			content.append(el("div", { class: "w-cal-head" }, el("strong", { style: "font-size:13px" }, title), el("div", { class: "w-row" }, prev, todayBtn, next)));

			const grid = el("div", { class: "w-cal-grid" });
			for (const d of ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]) grid.append(el("div", { class: "w-cal-dow" }, d));
			const startDow = new Date(Date.UTC(y, m, 1)).getUTCDay();
			const startCell = new Date(Date.UTC(y, m, 1 - startDow));
			const todayKey = new Date().toISOString().slice(0, 10);
			for (let i = 0; i < 35; i++) {
				const cur = new Date(startCell.getTime() + i * 86400000);
				const key = cur.toISOString().slice(0, 10);
				const out = cur.getUTCMonth() !== m;
				const dayEl = el("div", { class: "w-cal-day" + (out ? " out" : "") + (key === todayKey ? " today" : "") },
					el("span", { class: "w-cal-num" }, String(cur.getUTCDate()))
				);
				const evs = byDay.get(key) || [];
				for (const r of evs.slice(0, 3)) {
					const evBtn = el("button", { type: "button", class: "w-cal-ev", title: r.title }, r.title);
					const hi = highlightBg(r.highlightColor);
					if (hi) { evBtn.style.background = hi.bg; evBtn.style.borderLeft = "2px solid " + hi.dot; }
					evBtn.addEventListener("click", () => handleRowClick(r));
					dayEl.append(evBtn);
				}
				if (evs.length > 3) dayEl.append(el("span", { class: "w-faint" }, "+" + (evs.length - 3) + " more"));
				grid.append(dayEl);
			}
			content.append(grid);
			return;
		}

		if (mode === "timeline" && list.timeline) {
			const { startField, endField, groupField } = list.timeline;
			const toMs = (raw) => (typeof raw === "string" && /^\\d{4}-\\d{2}-\\d{2}/.test(raw) ? Date.parse(raw.slice(0, 10) + "T00:00:00Z") : NaN);
			const items = rows.map((r) => ({ r, s: toMs(r.raw[startField]), e: toMs(r.raw[endField]) })).filter((x) => Number.isFinite(x.s));
			if (!items.length) { content.append(el("div", { class: "w-empty" }, "No dated records to plot on the timeline.")); return; }
			const DAY = 86400000;
			let minMs = Math.min(...items.map((x) => x.s));
			let maxMs = Math.max(...items.map((x) => (Number.isFinite(x.e) && x.e >= x.s ? x.e : x.s) + DAY));
			if (maxMs - minMs < 7 * DAY) maxMs = minMs + 7 * DAY;
			const span = maxMs - minMs;
			const fmtD = (ms) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
			const tl = el("div", { class: "w-tl" });
			tl.append(el("div", { class: "w-tl-head" }, el("span", {}, list.recordTypeLabel || "Item"), el("div", { class: "w-tl-ticks" }, el("span", {}, fmtD(minMs)), el("span", {}, fmtD(minMs + span * 0.5)), el("span", {}, fmtD(maxMs - DAY)))));
			const todayMs = Date.now();
			const todayPct = todayMs >= minMs && todayMs <= maxMs ? ((todayMs - minMs) / span) * 100 : null;
			const pal = seriesPalette();
			const groups = new Map();
			for (const it of items) {
				const gk = groupField ? String(it.r.raw[groupField] || "Other") : "";
				const arr = groups.get(gk) || [];
				arr.push(it);
				groups.set(gk, arr);
			}
			let gi = 0;
			for (const [gk, grp] of groups) {
				if (gk) tl.append(el("div", { class: "w-tl-group" }, gk));
				const color = pal[gi++ % pal.length];
				for (const { r, s, e } of grp) {
					const end = (Number.isFinite(e) && e >= s ? e : s) + DAY;
					const left = ((s - minMs) / span) * 100;
					const width = Math.max(3, ((end - s) / span) * 100);
					const track = el("div", { class: "w-tl-track" });
					if (todayPct !== null) {
						const line = el("div", { class: "w-tl-today" });
						line.style.left = todayPct.toFixed(1) + "%";
						track.append(line);
					}
					const bar = el("button", { type: "button", class: "w-tl-bar", title: r.title + " (" + fmtD(s) + " – " + fmtD(end - DAY) + ")" }, width > 18 ? r.title : "");
					bar.style.left = left.toFixed(2) + "%";
					bar.style.width = Math.min(100 - left, width).toFixed(2) + "%";
					const hi = highlightBg(r.highlightColor);
					bar.style.background = hi ? hi.dot : color;
					bar.addEventListener("click", () => handleRowClick(r));
					track.append(bar);
					const lbl = el("button", { type: "button", class: "w-tl-label", title: r.title }, r.title);
					lbl.addEventListener("click", () => handleRowClick(r));
					tl.append(el("div", { class: "w-tl-row" }, lbl, track));
				}
			}
			content.append(tl);
			return;
		}

		if (mode === "tree" && list.tree) {
			const byId = new Map(rows.map((r) => [r.id, r]));
			const kids = new Map();
			const roots = [];
			for (const r of rows) {
				const pid = r.raw.__parentId;
				if (pid && pid !== r.id && byId.has(pid)) {
					const arr = kids.get(pid) || [];
					arr.push(r);
					kids.set(pid, arr);
				} else roots.push(r);
			}
			const flat = [];
			const seen = new Set();
			const walk = (r, depth) => {
				if (seen.has(r.id)) return;
				seen.add(r.id);
				const ch = kids.get(r.id) || [];
				flat.push({ r, depth, childCount: ch.length });
				if (!treeCollapsed.has(r.id)) for (const c of ch) walk(c, depth + 1);
			};
			for (const rootRow of roots) walk(rootRow, 0);
			for (const r of rows) if (!seen.has(r.id)) walk(r, 0);

			const cols = list.columns || [];
			const t = el("table", { class: "w-table" }, el("thead", {}, el("tr", {}, ...cols.map((c) => el("th", { class: c.numeric ? "num" : "" }, c.label)))));
			const tb = el("tbody");
			for (const node of flat) {
				const tr = el("tr", { class: "clickable" + (selectedId === node.r.id ? " selected" : "") }, ...cols.map((c, idx) => {
					if (idx === 0) {
						const cell = el("span", { class: "w-tree-cell" });
						cell.style.paddingLeft = (node.depth * 16) + "px";
						if (node.childCount > 0) {
							const tog = el("button", { type: "button", class: "w-tree-tog", "aria-label": "Toggle children" }, treeCollapsed.has(node.r.id) ? "▸" : "▾");
							tog.addEventListener("click", (e) => {
								e.stopPropagation();
								if (treeCollapsed.has(node.r.id)) treeCollapsed.delete(node.r.id);
								else treeCollapsed.add(node.r.id);
								drawBody();
							});
							cell.append(tog);
						} else cell.append(el("span", { class: "w-tree-sp" }));
						cell.append(renderCell(node.r.cells[c.field]));
						if (node.childCount > 0) cell.append(el("span", { class: "w-faint w-num" }, "(" + node.childCount + ")"));
						return el("td", {}, cell);
					}
					return el("td", { class: c.numeric ? "num" : "" }, renderCell(node.r.cells[c.field]));
				}));
				tr.addEventListener("click", () => handleRowClick(node.r));
				tb.append(tr);
			}
			t.append(tb);
			content.append(el("div", { class: "w-table-scroll" }, t));
			return;
		}

		// Table mode
		const cols = list.columns || [];
		const thead = el("thead", {}, el("tr", {}, ...cols.map((c) => {
			const arrow = sortCol === c.field ? (sortDir === 1 ? " ↑" : " ↓") : "";
			const th = el("th", { class: "sortable" + (c.numeric ? " num" : "") }, c.label + arrow);
			th.addEventListener("click", () => {
				if (sortCol === c.field) sortDir = -sortDir;
				else { sortCol = c.field; sortDir = c.numeric ? -1 : 1; }
				drawBody();
			});
			return th;
		})));
		const tbody = el("tbody");
		for (const r of rows) {
			const tr = el("tr", { class: "clickable" + (selectedId === r.id ? " selected" : "") }, ...cols.map((c) => {
				const cls = (c.numeric ? "num" : "") + (c.type === "date" || c.type === "datetime" ? " w-nowrap" : "");
				return el("td", { class: cls.trim() || null }, renderCell(r.cells[c.field]));
			}));
			const hi = highlightBg(r.highlightColor);
			if (hi) tr.style.boxShadow = "inset 3px 0 0 " + hi.dot;
			tr.addEventListener("click", () => handleRowClick(r));
			tbody.append(tr);
		}
		const tbl = el("table", { class: "w-table" }, thead, tbody);
		if (list.totals && Object.keys(list.totals).length) {
			const tfoot = el("tfoot", {}, el("tr", {}, ...cols.map((c, idx) => {
				const tot = list.totals[c.field];
				if (tot) return el("td", { class: c.numeric ? "num" : "" }, tot.formatted);
				return el("td", { class: "w-muted" }, idx === 0 ? "Total" : "");
			})));
			tbl.append(tfoot);
		}
		content.append(el("div", { class: "w-table-scroll" }, tbl));
	}

	function drawAll() {
		drawHeader(filteredItems().length);
		drawQuickFilters();
		drawBody();
	}
	drawAll();
	return card;
}
`;
