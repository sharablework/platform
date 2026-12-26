/**
 * MCP App widgets (§10.3): `record-list`, `record-detail`, `proposal-review` and `page` (a dashboard), rendered by MCP Apps hosts (Claude,
 * ChatGPT and others) inside the conversation:
 *
 * - Each widget is one self-contained HTML document: the data arrives in the tool result, so the sandbox needs no
 *   network access and its CSP allows none.
 * - A small inline JSON-RPC bridge speaks the MCP Apps postMessage protocol (`ui/initialize`, `ui/notifications/*`,
 *   `tools/call`, `ui/open-link`). The official client is ~60 times larger, which overflows ChatGPT's widget cache.
 * - URIs are content-hashed, so hosts fetch a changed widget, and a template serves any older hash, for hosts that
 *   keep tool lists from an earlier connection.
 * - Both the `ui.*` and the `openai/*` `_meta` keys are set.
 *
 * Values are written with `textContent` / DOM construction only: record data never becomes markup.
 */
import { createHash } from 'node:crypto';
import { type McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
	WIDGET_CHART_JS,
	WIDGET_CORE_JS,
	WIDGET_DETAIL_JS,
	WIDGET_LIST_JS,
	WIDGET_MARKDOWN_JS,
	WIDGET_STYLE_COMPACT,
} from './widget-runtime.ts';

export const WIDGET_MIME_TYPE = 'text/html;profile=mcp-app';
const PROTOCOL_VERSION = '2026-01-26';
const HANDSHAKE_TIMEOUT_MS = 3000;

export type WidgetName = 'record-list' | 'record-detail' | 'proposal-review' | 'page';

/** Tool `_meta` for a tool whose result a widget shows. */
export function widgetToolMeta(
	uri: string,
	opts: { invoking?: string; invoked?: string } = {},
): Record<string, unknown> {
	return {
		ui: { resourceUri: uri, visibility: ['model', 'app'] },
		'openai/outputTemplate': uri,
		'openai/widgetAccessible': true,
		...(opts.invoking ? { 'openai/toolInvocation/invoking': opts.invoking } : {}),
		...(opts.invoked ? { 'openai/toolInvocation/invoked': opts.invoked } : {}),
	};
}

/** Tool `_meta` for a tool only widgets call: hosts keep it from the model (§10.4). */
export function widgetOnlyToolMeta(): Record<string, unknown> {
	return { ui: { visibility: ['app'] }, 'openai/widgetAccessible': true, 'openai/visibility': 'private' };
}

const WIDGET_DESCRIPTIONS: Record<WidgetName, string> = {
	page: 'Complete interactive Sharable dashboard already rendered above for the user with all KPI cards, charts, tables, filters, and live record lists. Do not redraw or duplicate its KPI cards, charts, or tables in your reply — write only a brief 1–2 sentence summary or offer next steps.',
	'record-list':
		'Interactive Sharable record list already rendered above for the user (table, cards, board, search, filters, and inline detail view). Do not repeat the full table in your reply — give a brief summary or offer next steps.',
	'record-detail':
		'Complete Sharable record card already rendered above for the user with all formatted fields and lifecycle stages. Do not repeat every field in a table unless asked.',
	'proposal-review':
		'Interactive confirmation card already rendered above for the user with the proposed changes and Confirm/Not now buttons. Briefly let the user know it is waiting for their confirmation.',
};

function resourceMeta(name: WidgetName): Record<string, unknown> {
	return {
		ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: true },
		'openai/widgetAccessible': true,
		'openai/widgetCSP': { connect_domains: [], redirect_domains: [], resource_domains: [] },
		'openai/widgetPrefersBorder': true,
		'openai/widgetDescription': WIDGET_DESCRIPTIONS[name],
	};
}

const bridge = `
const app = (() => {
	const handlers = new Map();
	const pending = new Map();
	let nextId = 1;
	let host = window.openai ? "chatgpt" : "unknown";
	document.documentElement.dataset.host = host;
	function applyTheme(t) {
		if (t === "dark" || t === "light") {
			document.documentElement.dataset.theme = t;
			window.dispatchEvent(new CustomEvent("sharable:theme", { detail: t }));
		}
	}
	if (window.openai && window.openai.theme) applyTheme(window.openai.theme);
	const post = (m) => window.parent.postMessage(m, "*");
	function request(method, params) {
		const id = nextId++;
		return new Promise((resolve, reject) => {
			pending.set(id, { resolve, reject });
			post({ jsonrpc: "2.0", id, method, params });
		});
	}
	function notify(method, params) { post({ jsonrpc: "2.0", method, params }); }
	function on(method, fn) { handlers.set(method, [...(handlers.get(method) || []), fn]); }
	window.addEventListener("message", (e) => {
		const m = e.data;
		if (e.source !== window.parent || !m || m.jsonrpc !== "2.0") return;
		if (Object.prototype.hasOwnProperty.call(m, "id") && pending.has(m.id)) {
			const p = pending.get(m.id);
			pending.delete(m.id);
			if (m.error) p.reject(new Error(typeof m.error.message === "string" ? m.error.message : "The request failed."));
			else p.resolve(m.result);
			return;
		}
		if (typeof m.method !== "string") return;
		for (const fn of handlers.get(m.method) || []) fn(m.params);
		if (Object.prototype.hasOwnProperty.call(m, "id")) post({ jsonrpc: "2.0", id: m.id, result: {} });
	}, { passive: true });
	let lastW = -1, lastH = -1, scheduled = false;
	function reportSize() {
		if (scheduled) return;
		scheduled = true;
		requestAnimationFrame(() => {
			scheduled = false;
			const w = Math.ceil(document.documentElement.scrollWidth), h = Math.ceil(document.documentElement.scrollHeight);
			if (w === lastW && h === lastH) return;
			lastW = w; lastH = h;
			notify("ui/notifications/size-changed", { width: w, height: h });
			if (window.openai && typeof window.openai.notifyIntrinsicHeight === "function") window.openai.notifyIntrinsicHeight(h);
		});
	}
	on("ui/notifications/host-context-changed", (ctx) => { if (ctx && ctx.theme) applyTheme(ctx.theme); });
	const ready = (async () => {
		const result = await Promise.race([
			request("ui/initialize", { appInfo: { name: "sharable-mcp-app", version: "1.0.0" }, appCapabilities: { availableDisplayModes: ["inline"] }, protocolVersion: ${JSON.stringify(PROTOCOL_VERSION)} }),
			new Promise((r) => setTimeout(() => r({ timedOut: true }), ${HANDSHAKE_TIMEOUT_MS})),
		]);
		if (result && result.timedOut) {
			if (!window.openai) { host = "none"; document.documentElement.dataset.host = host; }
			window.dispatchEvent(new CustomEvent("sharable:nohost"));
			return null;
		}
		if (result && result.hostInfo && result.hostInfo.name) { host = String(result.hostInfo.name).toLowerCase(); document.documentElement.dataset.host = host; }
		if (result && result.hostContext && result.hostContext.theme) applyTheme(result.hostContext.theme);
		notify("ui/notifications/initialized", {});
		reportSize();
		return result;
	})().catch(() => null);
	if (typeof ResizeObserver === "function") new ResizeObserver(reportSize).observe(document.body);
	return {
		ready,
		on,
		reportSize,
		hasHost: () => host !== "none",
		async callTool(name, args) {
			await ready;
			if (window.openai && typeof window.openai.callTool === "function" && host === "chatgpt") return window.openai.callTool(name, args);
			return request("tools/call", { name, arguments: args });
		},
		async openLink(url) {
			await ready;
			if (window.openai && typeof window.openai.openExternal === "function") {
				try { return await window.openai.openExternal({ href: url }); } catch {}
			}
			try { return await request("ui/open-link", { url }); } catch { window.open(url, "_blank"); }
		},
	};
})();

function unwrapMeta(m) {
	if (!m || typeof m !== "object") return null;
	if (m.mcp_tool_result && m.mcp_tool_result._meta) return m.mcp_tool_result._meta;
	if (m.call_tool_result && m.call_tool_result._meta) return m.call_tool_result._meta;
	return m;
}

/** Calls render(structuredContent, meta) with each tool result, from any host. */
function onResult(render) {
	app.on("ui/notifications/tool-result", (r) => {
		if (!r) return;
		if (r.isError) return render(null, null, (r.content || []).map((c) => c.text || "").join(" "));
		render(r.structuredContent || null, unwrapMeta(r._meta || null));
	});
	if (window.openai && window.openai.toolOutput) render(window.openai.toolOutput, unwrapMeta(window.openai.toolResponseMetadata || null));
	window.addEventListener("openai:set_globals", (e) => {
		const g = e && e.detail && e.detail.globals;
		if (g && g.theme) {
			document.documentElement.dataset.theme = g.theme;
			window.dispatchEvent(new CustomEvent("sharable:theme", { detail: g.theme }));
		}
		if (g && Object.prototype.hasOwnProperty.call(g, "toolOutput")) render(g.toolOutput, unwrapMeta(g.toolResponseMetadata || (window.openai && window.openai.toolResponseMetadata) || null));
	});
}
function el(tag, attrs, ...kids) {
	const n = document.createElement(tag);
	for (const [k, v] of Object.entries(attrs || {})) {
		if (v === null || v === undefined) continue;
		if (k === "class") n.className = v;
		else n.setAttribute(k, String(v));
	}
	for (const k of kids) if (k !== null && k !== undefined) n.append(typeof k === "string" ? document.createTextNode(k) : k);
	return n;
}
function shown(v) {
	if (v === null || v === undefined || v === "") return "—";
	if (Array.isArray(v)) return v.map(shown).join(", ");
	if (typeof v === "object") return String(v.display ?? v.label ?? v.id ?? JSON.stringify(v));
	if (typeof v === "boolean") return v ? "Yes" : "No";
	return String(v);
}
function link(href, text) {
	const a = el("a", { href, target: "_blank", rel: "noreferrer", class: "w-link" }, text);
	a.addEventListener("click", (e) => { e.preventDefault(); app.openLink(href); });
	return a;
}
`;

function compactJs(s: string): string {
	return s
		.split('\n')
		.map((l) => l.trim())
		.filter((l) => l && !l.startsWith('//'))
		.join('\n');
}

function page(title: string, script: string, helpers: string[] = [WIDGET_CORE_JS]): string {
	const js = compactJs([bridge, ...helpers, script].join('\n'));
	return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${WIDGET_STYLE_COMPACT}</style></head><body><div id="root"><p class="w-muted">Loading…</p></div><script>${js}</script></body></html>`;
}

const recordList = page(
	'Records',
	`
const root = document.getElementById("root");
onResult((d, meta, error) => {
	root.replaceChildren();
	if (error || (!d && !(meta && meta["sharable/list"]))) {
		root.append(el("div", { class: "w-error" }, error || "Nothing to show."));
		return;
	}
	const list = meta && meta["sharable/list"];
	if (list) {
		if (list.theme) applyAppTheme(list.theme);
		if (list.theme && list.theme.badge) {
			const badge = el("span", { class: "w-badge-icon" }, list.theme.badge.letter);
			badge.style.background = list.theme.badge.bg;
			badge.style.color = list.theme.badge.fg;
			const hdr = el("header", { class: "w-header" },
				el("div", { class: "w-header-left" },
					badge,
					el("div", { class: "w-title-wrap" },
						el("div", { class: "w-app-sub" }, list.theme.appName || ""),
						el("h1", { class: "w-page-title" }, list.title || "Records")
					)
				),
				list.link ? el("div", { class: "w-header-right" }, actionLink(list.link, "Open in app", "w-btn sm")) : null
			);
			root.append(hdr);
		}
		root.append(renderList(list, {}));
		app.reportSize();
		return;
	}
	// Fallback when host omits _meta
	const cols = d.columns || [];
	const t = el("table", { class: "w-table" }, el("thead", {}, el("tr", {}, ...cols.map((c) => el("th", {}, c.label)))));
	const body = el("tbody");
	for (const item of d.items || []) body.append(el("tr", {}, ...cols.map((c) => el("td", {}, shown(item[c.field])))));
	t.append(body);
	root.append(el("div", { class: "w-card" },
		el("div", { class: "w-card-head" }, el("h2", { class: "w-card-title" }, d.title || "Records"), d.total !== undefined ? el("span", { class: "w-pill w-num" }, String(d.total)) : null),
		(d.items || []).length ? el("div", { class: "w-table-scroll" }, t) : el("div", { class: "w-empty" }, "No records.")
	));
	if (d.link) root.append(el("div", { class: "w-row" }, actionLink(d.link, "Open in the app", "w-btn sm")));
	app.reportSize();
});
window.addEventListener("sharable:nohost", () => {
	if (root.textContent === "Loading…") root.replaceChildren(el("p", { class: "w-muted" }, "This card needs a chat app that shows MCP App widgets."));
});
`,
	[WIDGET_CORE_JS, WIDGET_DETAIL_JS, WIDGET_LIST_JS],
);

const recordDetail = page(
	'Record',
	`
const root = document.getElementById("root");
function renderDetailView(d) {
	root.replaceChildren();
	if (d.theme) applyAppTheme(d.theme);
	const onTransition = app.hasHost() && d.id && d.recordType ? async (field, nextVal, statusNote, bar) => {
		for (const b of bar.querySelectorAll("button")) b.disabled = true;
		statusNote.textContent = "Updating…";
		try {
			const r = await app.callTool("update_record", { recordType: d.recordType, id: d.id, values: { [field]: nextVal } });
			if (r && r.isError) throw new Error((r.content || []).map((c) => c.text || "").join(" ") || "Could not update.");
			const sc = r && r.structuredContent;
			if (sc && sc.proposal) {
				statusNote.textContent = "Prepared for confirmation — confirm in the card or open the app.";
				return;
			}
			const fresh = await app.callTool("get_record", { recordType: d.recordType, id: d.id });
			const freshMeta = unwrapMeta((fresh && (fresh._meta || fresh.meta || (fresh.result && fresh.result._meta))) || null);
			if (freshMeta && freshMeta["sharable/display"]) renderDetailView(freshMeta["sharable/display"]);
			else statusNote.textContent = "Updated to " + nextVal + ".";
		} catch (e) {
			for (const b of bar.querySelectorAll("button")) b.disabled = false;
			statusNote.textContent = e && e.message ? e.message : String(e);
		}
	} : null;
	if (d.theme && d.theme.badge) {
		const badge = el("span", { class: "w-badge-icon" }, d.theme.badge.letter);
		badge.style.background = d.theme.badge.bg;
		badge.style.color = d.theme.badge.fg;
		root.append(el("header", { class: "w-header" },
			el("div", { class: "w-header-left" },
				badge,
				el("div", { class: "w-title-wrap" },
					el("div", { class: "w-app-sub" }, d.theme.appName + " · " + (d.recordTypeLabel || "Record")),
					el("h1", { class: "w-page-title" }, d.title || "Record")
				)
			),
			d.link ? el("div", { class: "w-header-right" }, actionLink(d.link, "Open in app", "w-btn sm")) : null
		));
		root.append(renderRecordDetail(d, { hideLink: true, onTransition }));
	} else {
		root.append(renderRecordDetail(d, { onTransition }));
	}
	app.reportSize();
}
onResult((record, meta, error) => {
	root.replaceChildren();
	const d = meta && meta["sharable/display"];
	if (error || (!d && !record)) {
		root.append(el("div", { class: "w-error" }, error || "Nothing to show."));
		return;
	}
	if (d) { renderDetailView(d); return; }
	const body = el("tbody");
	for (const [k, v] of Object.entries(record || {})) body.append(el("tr", {}, el("th", {}, k), el("td", {}, shown(v))));
	root.append(el("div", { class: "w-card" }, el("div", { class: "w-table-scroll" }, el("table", { class: "w-table" }, body))));
	app.reportSize();
});
window.addEventListener("sharable:nohost", () => {
	if (root.textContent === "Loading…") root.replaceChildren(el("p", { class: "w-muted" }, "This card needs a chat app that shows MCP App widgets."));
});
`,
	[WIDGET_CORE_JS, WIDGET_DETAIL_JS],
);

const proposalReview = page(
	'Confirm this change',
	`
const root = document.getElementById("root");
const verbs = { create: "Add", update: "Change", delete: "Delete" };
const opLabels = { create: "Create", update: "Update", delete: "Delete", action: "Action" };
onResult((d, meta, error) => {
	root.replaceChildren();
	if (meta && meta["sharable/theme"]) applyAppTheme(meta["sharable/theme"]);
	if (error || !d) { root.append(el("div", { class: "w-error" }, error || "Nothing to show.")); return; }
	const p = d.proposal;
	if (!p) {
		root.append(el("div", { class: "w-card" },
			el("div", { style: "font-weight:600;font-size:15px" }, d.saved || "Saved"),
			d.link ? el("div", { class: "w-row", style: "margin-top:10px" }, actionLink(d.link, "Open in the app", "w-btn sm")) : null
		));
		return;
	}
	const token = meta && meta["sharable/confirmToken"];
	const heading = p.operation === "action"
		? p.action.label + (p.title !== p.action.label ? ": " + p.title : "")
		: (verbs[p.operation] || "Change") + " " + p.recordTypeLabel.toLowerCase() + ": " + p.title;
	const card = el("div", { class: "w-card" });
	const opChip = el("span", { class: "w-chip" }, el("span", { class: "w-chip-dot" }), opLabels[p.operation] || p.operation);
	applyChipStyle(opChip, p.operation === "delete" ? "red" : p.operation === "create" ? "green" : "amber");
	card.append(
		el("div", { class: "w-row", style: "justify-content:space-between;margin-bottom:6px" },
			el("div", { style: "font-size:15px;font-weight:700" }, heading),
			opChip
		),
		el("div", { class: "w-muted", style: "margin-bottom:8px" }, "Your assistant prepared this. Nothing is saved until you confirm.")
	);
	if (p.origin && p.origin.reason) {
		card.append(el("div", { class: "w-callout", "data-tone": "warning", style: "margin-bottom:10px" },
			el("div", { class: "w-callout-body" }, el("div", { class: "w-muted", style: "color:var(--w-fg)" }, p.origin.reason))
		));
	}
	if (p.changes && p.changes.length) {
		const body = el("tbody");
		for (const c of p.changes) {
			const to = el("td", {});
			if (c.from !== undefined) to.append(el("span", { class: "w-from" }, c.from));
			to.append(el("strong", {}, c.to !== undefined ? c.to : "(empty)"));
			body.append(el("tr", {}, el("th", { style: "width:34%" }, c.label), to));
		}
		card.append(el("div", { class: "w-table-scroll", style: "margin-bottom:10px" }, el("table", { class: "w-table" }, body)));
	}
	const status = el("div", { class: "w-muted" });
	const err = el("div", {});
	const yesCls = p.operation === "delete" ? "w-btn danger" : "w-btn primary";
	const yes = el("button", { type: "button", class: yesCls }, p.operation === "delete" ? "Delete" : p.operation === "action" ? p.action.label : "Confirm");
	const no = el("button", { type: "button", class: "w-btn" }, "Not now");
	const actions = el("div", { class: "w-row" }, yes, no);
	card.append(actions, status, err);
	root.append(card);
	const finish = (text, tone) => {
		actions.remove();
		const done = el("div", { class: "w-callout", "data-tone": tone || "success" }, el("div", { class: "w-callout-body" }, el("div", { class: "w-callout-title" }, text)));
		status.replaceWith(done);
		app.reportSize();
	};
	if (p.status !== "pending") { finish("This change was " + p.status + ".", "neutral"); return; }
	if (!token || !app.hasHost()) {
		actions.replaceChildren(actionLink(d.confirmUrl, "Confirm in the app", "w-btn primary"));
		return;
	}
	async function decide(tool, done, tone) {
		yes.disabled = no.disabled = true; err.replaceChildren();
		try {
			const r = await app.callTool(tool, { proposal: p.id, token });
			if (r && r.isError) throw new Error((r.content || []).map((c) => c.text || "").join(" ") || "That didn't work.");
			finish(done, tone);
		} catch (e) {
			yes.disabled = no.disabled = false;
			err.replaceChildren(el("div", { class: "w-error", style: "margin-top:8px" }, e && e.message ? e.message : String(e)));
		}
	}
	yes.addEventListener("click", () => decide("confirm_proposal", p.operation === "delete" ? "Deleted." : p.operation === "action" ? "Done." : "Saved.", "success"));
	no.addEventListener("click", () => decide("dismiss_proposal", "Not saved.", "neutral"));
	app.reportSize();
});
window.addEventListener("sharable:nohost", () => {
	if (root.textContent === "Loading…") root.replaceChildren(el("p", { class: "w-muted" }, "This card needs a chat app that shows MCP App widgets."));
});
`,
);

/**
 * Full interactive Dashboard widget (`page`, §10.3):
 * Renders the app's exact theme, 12-column responsive layout, all 15 block kinds, all 10 interactive SVG chart types,
 * formatted KPIs with target/delta, safe Markdown, interactive embedded lists (table/cards/board + search/sort/tabs/peek),
 * pivot tables, callouts, actions, tabs, accordions, master-detail, forms, page filters & cross-filtering.
 */
const dashboard = page(
	'Dashboard',
	`
const root = document.getElementById("root");
let currentPage = null;
let detailSubscribers = new Map();

function renderMetricBlock(b) {
	const card = el("section", { class: "w-card" });
	if (b.title) card.append(el("div", { class: "w-card-head", style: "margin-bottom:6px" }, el("h2", { class: "w-card-title" }, b.title)));
	const val = el("div", { class: "w-metric-val", title: b.fullFormatted || b.formatted }, b.formatted || "—");
	card.append(val);
	if (b.goalPct !== undefined && b.targetFormatted) {
		const fill = el("div", { class: "w-progress-fill" });
		fill.style.width = Math.min(100, b.goalPct) + "%";
		card.append(el("div", { class: "w-progress-wrap" },
			el("div", { class: "w-progress-track" }, fill),
			el("span", { class: "w-muted w-num" }, b.goalPct + "% of " + b.targetFormatted + " target")
		));
	}
	if (typeof b.changePct === "number" && Number.isFinite(b.changePct)) {
		const up = b.changePct > 0.5, down = b.changePct < -0.5;
		const cls = "w-delta " + (up ? "up" : down ? "down" : "flat");
		const arrow = up ? "↗ " : down ? "↘ " : "— ";
		const pctStr = Math.abs(b.changePct).toFixed(Math.abs(b.changePct) < 10 ? 1 : 0) + "%";
		card.append(el("div", { class: "w-metric-sub" }, el("span", { class: cls }, arrow + pctStr), el("span", { class: "w-muted" }, "vs previous period")));
	}
	return card;
}

function renderChartBlock(b, ctx) {
	const card = el("section", { class: "w-card" });
	let showTable = false;
	const body = el("div");
	const toggleBtn = el("button", { type: "button", class: "w-btn ghost" }, "Data");
	const headRight = el("div", { class: "w-row" });
	if (b.selectParam && b.selectedValue) {
		const clearBtn = el("button", { type: "button", class: "w-filter-chip" }, "Filtered: " + b.selectedValue + " ×");
		clearBtn.addEventListener("click", () => ctx.onCrossFilter(b.selectParam, b.selectedValue));
		headRight.append(clearBtn);
	}
	if ((b.rows || []).length) headRight.append(toggleBtn);
	card.append(el("div", { class: "w-card-head" }, el("h2", { class: "w-card-title" }, b.title || ""), headRight), body);
	function draw() {
		body.replaceChildren(showTable ? renderChartDataTable(b) : renderChart(b, ctx));
		toggleBtn.textContent = showTable ? "Chart" : "Data";
		app.reportSize();
	}
	toggleBtn.addEventListener("click", () => { showTable = !showTable; draw(); });
	draw();
	return card;
}

function renderQueryTableBlock(b) {
	const card = el("section", { class: "w-card" });
	if (b.title) card.append(el("div", { class: "w-card-head" }, el("h2", { class: "w-card-title" }, b.title)));
	const rows = b.rows || [];
	if (!rows.length) { card.append(el("div", { class: "w-empty" }, "Nothing to show yet.")); return card; }
	let sortIdx = -1, sortDir = 1;
	const host = el("div", { class: "w-table-scroll" });
	card.append(host);
	function draw() {
		const sorted = sortIdx < 0 ? rows : [...rows].sort((a, c) => {
			const va = a.sortValues[sortIdx], vb = c.sortValues[sortIdx];
			if (va === vb) return 0;
			if (va === null || va === undefined) return 1;
			if (vb === null || vb === undefined) return -1;
			if (typeof va === "number" && typeof vb === "number") return (va - vb) * sortDir;
			return String(va).localeCompare(String(vb), undefined, { numeric: true }) * sortDir;
		});
		const t = el("table", { class: "w-table" });
		t.append(el("thead", {}, el("tr", {}, ...(b.columns || []).map((c, idx) => {
			const arrow = sortIdx === idx ? (sortDir === 1 ? " ↑" : " ↓") : "";
			const th = el("th", { class: "sortable" + (c.numeric ? " num" : "") }, c.label + arrow);
			th.addEventListener("click", () => {
				if (sortIdx === idx) sortDir = -sortDir;
				else { sortIdx = idx; sortDir = c.numeric ? -1 : 1; }
				draw();
			});
			return th;
		}))));
		const tb = el("tbody");
		for (const r of sorted) tb.append(el("tr", {}, ...(r.cells || []).map((cell, idx) => el("td", { class: b.columns[idx] && b.columns[idx].numeric ? "num" : "" }, renderCell(cell)))));
		t.append(tb);
		host.replaceChildren(t);
	}
	draw();
	return card;
}

function renderPivotBlock(b) {
	const card = el("section", { class: "w-card" });
	if (b.title) card.append(el("div", { class: "w-card-head" }, el("h2", { class: "w-card-title" }, b.title)));
	if (!(b.rowKeys || []).length) { card.append(el("div", { class: "w-empty" }, "Nothing to show yet.")); return card; }
	const t = el("table", { class: "w-table" });
	t.append(el("thead", {}, el("tr", {},
		el("th", { class: "w-sticky-col" }, b.rowHeader || ""),
		...b.colKeys.map((ck) => el("th", { class: "num" }, ck)),
		el("th", { class: "num w-pivot-total" }, "Total")
	)));
	const tb = el("tbody");
	for (const rk of b.rowKeys) {
		tb.append(el("tr", {},
			el("td", { class: "w-sticky-col", style: "font-weight:600;white-space:nowrap" }, rk),
			...b.colKeys.map((ck) => {
				const cell = b.cells[rk + "\\0" + ck];
				return el("td", { class: "num" }, cell ? cell.formatted : "—");
			}),
			el("td", { class: "num w-pivot-total" }, b.rowTotals[rk] || "—")
		));
	}
	t.append(tb);
	t.append(el("tfoot", {}, el("tr", {},
		el("td", { class: "w-sticky-col" }, "Total"),
		...b.colKeys.map((ck) => el("td", { class: "num" }, b.colTotals[ck] || "—")),
		el("td", { class: "num w-pivot-total" }, b.grandTotal || "—")
	)));
	card.append(el("div", { class: "w-table-scroll" }, t));
	return card;
}

function renderActionButton(item, ctx) {
	const cls = "w-btn sm" + (item.variant === "primary" ? " primary" : item.variant === "soft" ? " soft" : "");
	const t = item.target || {};
	if (t.kind === "url" && t.url) return actionLink(t.url, item.label, cls);
	if (t.kind === "page" && t.page && ctx.canCallTool) {
		const btn = el("button", { type: "button", class: cls }, item.label);
		btn.addEventListener("click", () => ctx.switchPage(t.page));
		return btn;
	}
	if (item.href) return actionLink(item.href, item.label, cls);
	return el("button", { type: "button", class: cls, disabled: "true" }, item.label);
}

function renderFormBlock(b, ctx) {
	const card = el("section", { class: "w-card" });
	card.append(el("div", { class: "w-card-head" }, el("h2", { class: "w-card-title" }, b.title || "Form"), el("span", { class: "w-muted" }, b.recordTypeLabel || "")));
	if (!b.canSubmitInline || !ctx.canCallTool) {
		const chips = el("div", { class: "w-chips-wrap", style: "margin-bottom:10px" });
		for (const f of (b.fields || []).slice(0, 8)) chips.append(el("span", { class: "w-chip" }, f.label + (f.required ? " *" : "")));
		card.append(el("div", { class: "w-muted", style: "margin-bottom:8px" }, "Form fields:"), chips);
		if (b.href) card.append(el("div", { class: "w-row" }, actionLink(b.href, "Open form in app", "w-btn primary sm")));
		return card;
	}
	const form = el("form", { class: "w-form-grid" });
	const inputs = {};
	for (const f of b.fields || []) {
		const isLong = f.type === "longText";
		const wrap = el("div", { class: "w-form-field" + (isLong ? " full" : "") },
			el("label", { class: "w-filter-label" }, f.label + (f.required ? " *" : ""))
		);
		let ctrl;
		if (f.type === "select" && f.options && f.options.length) {
			ctrl = el("select", { class: "w-select", ...(f.required ? { required: "true" } : {}) }, el("option", { value: "" }, "Select…"), ...f.options.map((o) => el("option", { value: o.value }, o.label)));
		} else if (f.type === "boolean") {
			ctrl = el("select", { class: "w-select" }, el("option", { value: "" }, "—"), el("option", { value: "true" }, "Yes"), el("option", { value: "false" }, "No"));
		} else if (isLong) {
			ctrl = el("textarea", { class: "w-input", rows: 2, ...(f.required ? { required: "true" } : {}) });
		} else {
			const typeMap = { email: "email", url: "url", date: "date", number: "number", currency: "number", percent: "number" };
			ctrl = el("input", { class: "w-input", type: typeMap[f.type] || "text", step: f.type === "currency" || f.type === "number" || f.type === "percent" ? "any" : null, ...(f.required ? { required: "true" } : {}) });
		}
		inputs[f.name] = { ctrl, field: f };
		wrap.append(ctrl);
		form.append(wrap);
	}
	const status = el("div", { class: "w-muted" });
	const submit = el("button", { type: "submit", class: "w-btn primary sm" }, b.submitLabel || "Submit");
	form.append(el("div", { class: "w-form-field full" }, el("div", { class: "w-row" }, submit, status)));
	form.addEventListener("submit", async (e) => {
		e.preventDefault();
		const values = {};
		for (const [name, { ctrl, field }] of Object.entries(inputs)) {
			const raw = ctrl.value;
			if (raw === "") continue;
			if (field.type === "number" || field.type === "currency" || field.type === "percent") values[name] = Number(raw);
			else if (field.type === "boolean") values[name] = raw === "true";
			else values[name] = raw;
		}
		submit.disabled = true; status.textContent = "Saving…";
		try {
			const r = await app.callTool("create_record", { recordType: b.recordType, values });
			if (r && r.isError) throw new Error((r.content || []).map((c) => c.text || "").join(" ") || "Could not save.");
			const sc = r && r.structuredContent;
			if (sc && sc.proposal) {
				status.textContent = "Prepared for confirmation — check the confirmation card or open the app.";
			} else {
				status.textContent = "Saved!";
				form.reset();
				ctx.refresh();
			}
		} catch (err) {
			status.textContent = err && err.message ? err.message : String(err);
		} finally {
			submit.disabled = false;
		}
	});
	card.append(form);
	return card;
}

function renderBlock(b, ctx) {
	if (!b) return el("div");
	if (b.kind === "metric") return renderMetricBlock(b);
	if (b.kind === "chart") return renderChartBlock(b, ctx);
	if (b.kind === "table") return renderQueryTableBlock(b);
	if (b.kind === "pivot") return renderPivotBlock(b);
	if (b.kind === "view") return renderList(b.list, ctx);
	if (b.kind === "markdown") return el("div", { class: "w-plain" }, renderMarkdown(b.content));
	if (b.kind === "callout") {
		const box = el("div", { class: "w-callout", "data-tone": b.tone || "info" },
			el("div", { class: "w-callout-body" },
				b.title ? el("div", { class: "w-callout-title" }, b.title) : null,
				renderMarkdown(b.content)
			),
			b.action ? renderActionButton(b.action, ctx) : null
		);
		return box;
	}
	if (b.kind === "actions") {
		const wrap = el("div", { class: b.title ? "w-card" : "w-plain" });
		if (b.title) wrap.append(el("div", { class: "w-card-head" }, el("h2", { class: "w-card-title" }, b.title)));
		wrap.append(el("div", { class: "w-actions-bar" }, ...(b.items || []).map((it) => renderActionButton(it, ctx))));
		return wrap;
	}
	if (b.kind === "tabs") {
		const card = el("section", { class: "w-card" });
		if (b.title) card.append(el("div", { class: "w-card-head" }, el("h2", { class: "w-card-title" }, b.title)));
		let active = 0;
		const bar = el("div", { class: "w-tabs-list", role: "tablist" });
		const panel = el("div");
		const draw = () => {
			bar.replaceChildren(...(b.tabs || []).map((t, i) => {
				const btn = el("button", { type: "button", class: "w-tab-btn", role: "tab", "aria-selected": String(i === active) }, t.label);
				btn.addEventListener("click", () => { active = i; draw(); });
				return btn;
			}));
			const cur = (b.tabs || [])[active];
			const grid = el("div", { class: "w-nested-grid" });
			for (const c of (cur && cur.cells) || []) {
				const cell = el("div", { class: "w-cell", "data-span": c.span }, renderBlock(c.block, ctx));
				cell.style.gridColumn = "span " + Math.max(1, Math.min(12, c.span || 12));
				grid.append(cell);
			}
			panel.replaceChildren(grid);
			app.reportSize();
		};
		card.append(bar, panel);
		draw();
		return card;
	}
	if (b.kind === "accordion") {
		const wrap = el("div", { class: "w-plain" });
		if (b.title) wrap.append(el("h2", { class: "w-card-title" }, b.title));
		const acc = el("div", { class: "w-acc" });
		const items = b.items || [];
		const hasDefault = items.some((it) => it.defaultOpen);
		items.forEach((it, idx) => {
			let open = hasDefault ? Boolean(it.defaultOpen) : idx === 0;
			const itemEl = el("div", { class: "w-acc-item", "data-open": String(open) });
			const chev = el("span", { class: "w-acc-chev" }, "▾");
			const btn = el("button", { type: "button", class: "w-acc-btn", "aria-expanded": String(open) }, it.label, chev);
			const body = el("div", { class: "w-acc-body" });
			const grid = el("div", { class: "w-nested-grid" });
			for (const c of it.cells || []) {
				const cell = el("div", { class: "w-cell", "data-span": c.span }, renderBlock(c.block, ctx));
				cell.style.gridColumn = "span " + Math.max(1, Math.min(12, c.span || 12));
				grid.append(cell);
			}
			body.append(grid);
			body.style.display = open ? "" : "none";
			btn.addEventListener("click", () => {
				open = !open;
				itemEl.setAttribute("data-open", String(open));
				btn.setAttribute("aria-expanded", String(open));
				body.style.display = open ? "" : "none";
				app.reportSize();
			});
			itemEl.append(btn, body);
			acc.append(itemEl);
		});
		wrap.append(acc);
		return wrap;
	}
	if (b.kind === "detail") {
		const card = el("section", { class: "w-card" });
		if (b.title) card.append(el("div", { class: "w-card-head" }, el("h2", { class: "w-card-title" }, b.title)));
		const host = el("div");
		card.append(host);
		const showRecord = (rec) => {
			host.replaceChildren();
			if (!rec) {
				host.append(el("div", { class: "w-empty" },
					el("div", { style: "font-weight:600;color:var(--w-fg)" }, b.emptyTitle || ("Select a " + (b.recordTypeLabel || "record").toLowerCase() + " to inspect")),
					el("div", { class: "w-muted", style: "margin-top:3px" }, "Click any row in the linked list to see its details here.")
				));
			} else {
				host.append(renderRecordDetail(rec, { inline: true, hideLink: true }));
			}
			app.reportSize();
		};
		showRecord(b.record || null);
		const list = detailSubscribers.get(b.param) || [];
		list.push(showRecord);
		detailSubscribers.set(b.param, list);
		return card;
	}
	if (b.kind === "form") return renderFormBlock(b, ctx);
	if (b.kind === "embed") {
		const card = el("section", { class: "w-card" });
		if (b.title) card.append(el("div", { class: "w-card-head" }, el("h2", { class: "w-card-title" }, b.title)));
		card.append(el("div", { class: "w-embed-card" },
			el("div", { style: "min-width:0" },
				el("div", { style: "font-weight:600;font-size:13px" }, b.provider + " embed"),
				el("div", { class: "w-muted", style: "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:340px" }, b.url)
			),
			actionLink(b.url, "Open in new tab", "w-btn sm")
		));
		return card;
	}
	if (b.kind === "image") {
		return el("div", { class: "w-embed-card" },
			el("div", {}, el("div", { style: "font-weight:600;font-size:13px" }, b.alt || "Image"), el("div", { class: "w-muted" }, "Images open in the web app.")),
			b.href ? actionLink(b.href, "View in app", "w-btn sm") : null
		);
	}
	if (b.kind === "component") {
		const card = el("section", { class: "w-card" });
		if (b.title) card.append(el("div", { class: "w-card-head" }, el("h2", { class: "w-card-title" }, b.title)));
		card.append(el("div", { class: "w-embed-card" },
			el("div", {}, el("div", { style: "font-weight:600;font-size:13px" }, b.label || b.component), b.description ? el("div", { class: "w-muted" }, b.description) : null),
			b.href ? actionLink(b.href, "Open in app", "w-btn sm") : null
		));
		return card;
	}
	return el("section", { class: "w-card" },
		b.title ? el("div", { class: "w-card-head" }, el("h2", { class: "w-card-title" }, b.title)) : null,
		el("div", { class: "w-muted" }, b.reason || "You can't see this.")
	);
}

function renderRichPage(p, loadingBar) {
	currentPage = p;
	detailSubscribers = new Map();
	if (p.theme) applyAppTheme(p.theme);
	root.replaceChildren();
	if (loadingBar) root.append(loadingBar);

	const canCallTool = app.hasHost();
	async function reload(nextPage, nextFilters) {
		if (!canCallTool || !p.tool || !p.tool.name) return;
		const bar = el("div", { class: "w-loading-bar" });
		root.prepend(bar);
		try {
			const args = { ...(p.tool.baseArgs || {}), page: nextPage || p.page.name };
			const clean = {};
			for (const [k, v] of Object.entries(nextFilters || {})) if (v) clean[k] = v;
			if (Object.keys(clean).length) args.filters = clean;
			const r = await app.callTool(p.tool.name, args);
			bar.remove();
			if (r && r.isError) return;
			const nextMeta = unwrapMeta((r && (r._meta || r.meta || (r.result && r.result._meta))) || null);
			if (nextMeta && nextMeta["sharable/page"]) renderRichPage(nextMeta["sharable/page"]);
		} catch {
			bar.remove();
		}
	}

	const ctx = {
		canCallTool,
		switchPage: (name) => reload(name, {}),
		refresh: () => reload(p.page.name, p.activeFilters),
		onCrossFilter: (param, val) => {
			const next = { ...(p.activeFilters || {}) };
			if (next[param] === val) delete next[param];
			else next[param] = val;
			reload(p.page.name, next);
		},
		onSelectRow: (param, row, list) => {
			// Instant client-side master-detail update
			const subs = detailSubscribers.get(param) || [];
			const isSame = p.activeFilters && p.activeFilters[param] === row.id;
			for (const fn of subs) {
				fn(isSame ? null : { title: row.title, recordTypeLabel: list.recordTypeLabel, detail: row.detail });
			}
			// Also re-filter sibling charts/metrics when host supports tool calls
			if (canCallTool) ctx.onCrossFilter(param, row.id);
		},
	};

	// Header
	const badge = el("span", { class: "w-badge-icon" }, (p.app && p.app.badge && p.app.badge.letter) || "S");
	if (p.app && p.app.badge) { badge.style.background = p.app.badge.bg; badge.style.color = p.app.badge.fg; }
	const subRow = el("div", { class: "w-app-sub" }, (p.app && p.app.name) || "");
	if (p.mode === "preview") subRow.append(el("span", { class: "w-pill" }, "Preview"));
	const right = el("div", { class: "w-header-right" });
	if (p.pages && p.pages.length > 1 && canCallTool) {
		const tabs = el("nav", { class: "w-page-tabs", "aria-label": "Pages" });
		for (const pg of p.pages) {
			const btn = el("button", { type: "button", class: "w-page-tab", ...(pg.name === p.page.name ? { "aria-current": "page" } : {}) }, pg.label);
			if (pg.name !== p.page.name) btn.addEventListener("click", () => ctx.switchPage(pg.name));
			tabs.append(btn);
		}
		right.append(tabs);
	}
	if (p.links && p.links.primary) {
		right.append(actionLink(p.links.primary, p.links.primaryLabel || "Open in app", "w-btn sm"));
	}
	root.append(el("header", { class: "w-header" },
		el("div", { class: "w-header-left" }, badge, el("div", { class: "w-title-wrap" }, subRow, el("h1", { class: "w-page-title" }, p.page.label || "Dashboard"))),
		right
	));

	// Page Filter Bar
	if ((p.parameters && p.parameters.length) || Object.keys(p.activeFilters || {}).length) {
		const bar = el("div", { class: "w-filter-bar" });
		for (const param of p.parameters || []) {
			const field = el("div", { class: "w-filter-field" }, el("label", { class: "w-filter-label" }, param.label));
			if (param.options && param.options.length) {
				const sel = el("select", { class: "w-select" },
					el("option", { value: "" }, "All"),
					...param.options.map((o) => el("option", { value: o.value, ...(param.value === o.value ? { selected: "true" } : {}) }, o.label))
				);
				sel.addEventListener("change", () => {
					const next = { ...(p.activeFilters || {}) };
					if (sel.value) next[param.name] = sel.value; else delete next[param.name];
					reload(p.page.name, next);
				});
				field.append(sel);
			} else {
				const inp = el("input", { class: "w-input", placeholder: "Any", value: param.value || "" });
				const commit = () => {
					const next = { ...(p.activeFilters || {}) };
					if (inp.value.trim()) next[param.name] = inp.value.trim(); else delete next[param.name];
					reload(p.page.name, next);
				};
				inp.addEventListener("change", commit);
				field.append(inp);
			}
			bar.append(field);
		}
		const activeEntries = Object.entries(p.activeFilters || {});
		if (activeEntries.length) {
			const chips = el("div", { class: "w-active-chips" });
			for (const [k, v] of activeEntries) {
				const metaP = (p.parameters || []).find((x) => x.name === k);
				const lbl = metaP ? metaP.label : k;
				const optLbl = metaP && metaP.options ? ((metaP.options.find((o) => o.value === v) || {}).label || v) : v;
				const chip = el("button", { type: "button", class: "w-filter-chip" }, lbl + ": " + optLbl + " ×");
				chip.addEventListener("click", () => {
					const next = { ...(p.activeFilters || {}) };
					delete next[k];
					reload(p.page.name, next);
				});
				chips.append(chip);
			}
			if (activeEntries.length > 1) {
				const clr = el("button", { type: "button", class: "w-btn ghost" }, "Clear all");
				clr.addEventListener("click", () => reload(p.page.name, {}));
				chips.append(clr);
			}
			bar.append(chips);
		}
		root.append(bar);
	}

	if (p.message) root.append(el("div", { class: "w-muted" }, p.message));

	// 12-Column Responsive Layout Rows
	if (!(p.rows || []).length && !p.message) {
		root.append(el("div", { class: "w-card" }, el("div", { class: "w-empty" }, "Nothing on this dashboard yet.")));
	}
	for (const row of p.rows || []) {
		const gridRow = el("div", { class: "w-grid-row" });
		for (const cell of row.cells || []) {
			const span = Math.max(1, Math.min(12, cell.span || 12));
			const cellEl = el("div", { class: "w-cell", "data-span": span }, renderBlock(cell.block, ctx));
			cellEl.style.gridColumn = "span " + span;
			gridRow.append(cellEl);
		}
		root.append(gridRow);
	}
	app.reportSize();
}

window.addEventListener("sharable:theme", () => {
	if (currentPage) renderRichPage(currentPage);
});

onResult((d, meta, error) => {
	root.replaceChildren();
	if (error || (!d && !(meta && meta["sharable/page"]))) {
		root.append(el("div", { class: "w-error" }, error || "Nothing to show."));
		return;
	}
	const rich = meta && meta["sharable/page"];
	if (rich) { renderRichPage(rich); return; }

	// Graceful fallback if host omits _meta
	root.append(el("header", { class: "w-header" }, el("h1", { class: "w-page-title" }, d.page || "Dashboard")));
	if (d.message) root.append(el("p", { class: "w-muted" }, d.message));
	const fmt = (v) => typeof v === "number" ? v.toLocaleString(undefined, { maximumFractionDigits: 2 }) : shown(v);
	const nums = (d.blocks || []).filter((b) => b.kind === "number");
	if (nums.length) {
		const row = el("div", { class: "w-grid-row" });
		const sp = Math.max(3, Math.floor(12 / nums.length));
		for (const b of nums) {
			const c = el("div", { class: "w-cell", "data-span": sp }, renderMetricBlock({ title: b.title, formatted: b.value === null ? "—" : fmt(b.value), fullFormatted: b.value === null ? "—" : fmt(b.value) }));
			c.style.gridColumn = "span " + sp;
			row.append(c);
		}
		root.append(row);
	}
	for (const b of d.blocks || []) {
		if (b.kind === "number") continue;
		if (b.kind === "text") root.append(renderMarkdown(b.text || ""));
		else if (b.kind === "table") {
			const cols = b.columns || [];
			const t = el("table", { class: "w-table" }, el("thead", {}, el("tr", {}, ...cols.map((c) => el("th", {}, c)))), el("tbody", {}, ...(b.rows || []).slice(0, 50).map((r) => el("tr", {}, ...cols.map((c) => el("td", {}, fmt(r[c])))))));
			root.append(el("section", { class: "w-card" }, b.title ? el("div", { class: "w-card-head" }, el("h2", { class: "w-card-title" }, b.title)) : null, el("div", { class: "w-table-scroll" }, t)));
		} else if (b.kind === "list") {
			root.append(el("section", { class: "w-card" }, b.title ? el("div", { class: "w-card-head" }, el("h2", { class: "w-card-title" }, b.title)) : null, el("div", { class: "w-muted" }, "Open the app to view this list.")));
		} else if (b.kind === "unavailable") {
			root.append(el("section", { class: "w-card" }, el("div", { class: "w-muted" }, b.reason || "You can't see this.")));
		} else {
			const cols = b.columns || [];
			const m = cols[cols.length - 1] || cols[0];
			const x = cols[0];
			root.append(renderChartBlock({
				title: b.title,
				chart: b.chart || "bar",
				xLabel: x || "",
				series: [{ key: m, label: m, format: "number" }],
				rows: (b.rows || []).slice(0, 24).map((r) => ({ x: shown(r[x]), rawX: shown(r[x]), values: [Number(r[m]) || 0], formatted: [fmt(r[m])] })),
				countsOnly: false,
			}, {}));
		}
	}
	const href = d.link || (d.links && (d.links.preview || d.links.app));
	if (href) root.append(el("div", { class: "w-row" }, actionLink(href, d.links && d.links.preview ? "Open the preview" : "Open in the app", "w-btn sm")));
	app.reportSize();
});
window.addEventListener("sharable:nohost", () => {
	if (root.textContent === "Loading…") root.replaceChildren(el("p", { class: "w-muted" }, "This card needs a chat app that shows MCP App widgets."));
});
`,
	[WIDGET_CORE_JS, WIDGET_MARKDOWN_JS, WIDGET_CHART_JS, WIDGET_DETAIL_JS, WIDGET_LIST_JS],
);

const HTML: Record<WidgetName, string> = {
	'record-list': recordList,
	'record-detail': recordDetail,
	'proposal-review': proposalReview,
	page: dashboard,
};

/** The content-hashed URI of a widget: it changes exactly when the widget's HTML does. */
export function widgetUri(name: WidgetName): string {
	return `ui://sharable/${name}.${createHash('sha256').update(HTML[name]).digest('hex').slice(0, 12)}.html`;
}

export function widgetHtml(name: WidgetName): string {
	return HTML[name];
}

/** Register every widget, under its hashed URI and a template that answers for any hash. */
export function registerWidgets(server: McpServer): void {
	for (const name of Object.keys(HTML) as WidgetName[]) {
		const meta = resourceMeta(name);
		const read = (uri: string) => ({
			contents: [{ uri, mimeType: WIDGET_MIME_TYPE, text: HTML[name], _meta: meta }],
		});
		const metadata = { title: name, mimeType: WIDGET_MIME_TYPE, _meta: meta };
		server.registerResource(`widget-${name}`, widgetUri(name), metadata, async () => read(widgetUri(name)));
		server.registerResource(
			`widget-${name}-any-version`,
			new ResourceTemplate(`ui://sharable/${name}.{version}.html`, { list: undefined }),
			metadata,
			async (uri) => read(uri.href),
		);
	}
}

// -------------------------------------------------------------------------------------------------
// UI components as widgets (§9.4 `mcpWidget`)
// -------------------------------------------------------------------------------------------------

/** A UI component, as the app runtime has it. */
export interface ComponentWidget {
	name: string;
	label: string;
	code: string;
	hash: string;
	capabilities: { data?: Record<string, string[]>; actions?: string[] };
}

/**
 * The adapter between the component runtime and the chat app: the runtime's bridge calls become the app's own MCP
 * tools, called by the chat app as the person. What the component declares is checked here, in its own frame, so in
 * a chat app it limits a component that behaves; what the person may do is still checked by every tool.
 */
const componentAdapter = `
(() => {
	const caps = JSON.parse(document.getElementById("sw-caps").textContent);
	const OPS = { "data.list": "read", "data.get": "read", "data.create": "create", "data.update": "update", "data.delete": "delete" };
	const listeners = [];
	let theme = "light";
	let tool = null;
	let wanted = false;
	const deliver = (m) => { for (const fn of listeners) fn(m); };
	const sendInit = () => {
		if (!wanted || !tool) return;
		deliver({ ul: 1, type: "init", props: tool.props || {}, record: tool.record || undefined, params: tool.params || {}, theme: { colorScheme: theme, primaryColor: tool.primaryColor || "sharable", app: tool.theme || {}, brand: tool.brand } });
	};
	app.ready.then((r) => { const t = r && r.hostContext && r.hostContext.theme; if (t === "dark" || t === "light") theme = t; sendInit(); });
	onResult((data, _meta, error) => {
		if (error) { document.getElementById("root").textContent = error; return; }
		tool = data || {};
		sendInit();
	});
	const allowed = (method, args) => {
		if (method === "functions.call") return (caps.actions || []).includes(String(args[0]));
		const op = OPS[method];
		return Boolean(op && caps.data && (caps.data[String(args[0])] || []).includes(op));
	};
	const result = (r) => {
		if (r && r.isError) throw new Error((r.content || []).map((c) => c.text || "").join(" ") || "It didn't work.");
		return r && r.structuredContent;
	};
	async function call(method, args) {
		if (!allowed(method, args)) throw new Error("This component didn't declare '" + method + "' on '" + String(args[0]) + "'.");
		const rt = String(args[0]);
		const o = args[1] || {};
		switch (method) {
			case "data.list": {
				const a = { recordType: rt, limit: Math.min(o.limit || 100, 100) };
				if (o.filter) a.filter = o.filter;
				if (o.sort && o.sort.length) a.sort = o.sort.map((s) => (s.direction === "desc" ? "-" : "") + s.field).join(",");
				const r = result(await app.callTool("list_records", a));
				return (r && r.items) || [];
			}
			case "data.get": return result(await app.callTool("get_record", { recordType: rt, id: String(args[1]) }));
			case "data.create": return result(await app.callTool("create_record", { recordType: rt, values: args[1] || {} }));
			case "data.update": return result(await app.callTool("update_record", { recordType: rt, id: String(args[1]), values: args[2] || {} }));
			case "data.delete": result(await app.callTool("delete_record", { recordType: rt, id: String(args[1]) })); return null;
			case "functions.call": {
				const r = result(await app.callTool(rt, { ...(o.input || {}), ...(o.recordId ? { recordId: o.recordId } : {}) }));
				if (r && r.done === false) throw new Error(r.error || "It didn't work.");
				return r && (r.result !== undefined ? r.result : r);
			}
		}
	}
	window.__ulTransport = {
		listen: (fn) => listeners.push(fn),
		send: (m) => {
			if (!m || m.ul !== 1) return;
			if (m.type === "ready") { wanted = true; sendInit(); return; }
			if (m.type === "resize" || m.type === "notify" || m.type === "change") return;
			if (m.type === "navigate") { if (tool && tool.link) app.openLink(tool.link); return; }
			if (!m.id || !m.method) return;
			call(m.method, Array.isArray(m.args) ? m.args : []).then(
				(r) => deliver({ ul: 1, id: m.id, result: r }),
				(e) => deliver({ ul: 1, id: m.id, error: e && e.message ? e.message : "It didn't work." }),
			);
		},
	};
})();
`;

/** The widget document for a UI component: the runtime from the app's own address, the component inline. */
export function componentWidgetHtml(c: ComponentWidget, webOrigin: string): string {
	const runtime = `${webOrigin}/component-runtime`;
	const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
	// Keep `bridge` and `componentAdapter` inside one closed scope so untrusted component code cannot reach `app.callTool`
	// directly and must go through the capability-checked `__ulTransport`.
	return `<!doctype html><html><head><meta charset="utf-8"><title>${c.label.replace(/[<&"]/g, '')}</title>
<link rel="stylesheet" href="${runtime}/runtime.css">
<style>html,body{margin:0;background:transparent}body{padding:8px}</style></head>
<body><div id="root"></div>
<script type="application/json" id="sw-caps">${json(c.capabilities)}</script>
<script>(() => {
${bridge}
${componentAdapter}
})();</script>
<script src="${runtime}/runtime.js"></script>
<script>${c.code.replace(/<\/script/gi, '<\\/script')}</script>
</body></html>`;
}

export function componentWidgetUri(c: Pick<ComponentWidget, 'name' | 'hash'>): string {
	return `ui://sharable/component-${c.name}.${c.hash}.html`;
}

/** Register a component's widget: its URI changes with its code; older URIs read the current one. */
export function registerComponentWidget(server: McpServer, c: ComponentWidget, webOrigin: string): void {
	const origin = new URL(webOrigin).origin;
	const meta = {
		ui: { csp: { connectDomains: [], resourceDomains: [origin] }, prefersBorder: true },
		'openai/widgetAccessible': true,
		'openai/widgetCSP': { connect_domains: [], redirect_domains: [], resource_domains: [origin] },
		'openai/widgetPrefersBorder': true,
	};
	const read = (uri: string) => ({
		contents: [{ uri, mimeType: WIDGET_MIME_TYPE, text: componentWidgetHtml(c, origin), _meta: meta }],
	});
	const metadata = { title: c.label, mimeType: WIDGET_MIME_TYPE, _meta: meta };
	server.registerResource(`component-${c.name}`, componentWidgetUri(c), metadata, async () =>
		read(componentWidgetUri(c)),
	);
	server.registerResource(
		`component-${c.name}-any-version`,
		new ResourceTemplate(`ui://sharable/component-${c.name}.{version}.html`, { list: undefined }),
		metadata,
		async (uri) => read(uri.href),
	);
}
