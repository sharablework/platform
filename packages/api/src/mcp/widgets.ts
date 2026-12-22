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
 * Values are written with `textContent` only: record data never becomes markup.
 */
import { createHash } from 'node:crypto';
import { type McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';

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

function resourceMeta(): Record<string, unknown> {
	return {
		ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: true },
		'openai/widgetAccessible': true,
		'openai/widgetCSP': { connect_domains: [], redirect_domains: [], resource_domains: [] },
		'openai/widgetPrefersBorder': true,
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
		if (t === "dark" || t === "light") document.documentElement.dataset.theme = t;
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
		if (g && g.theme) document.documentElement.dataset.theme = g.theme;
		if (g && Object.prototype.hasOwnProperty.call(g, "toolOutput")) render(g.toolOutput, unwrapMeta(g.toolResponseMetadata || (window.openai && window.openai.toolResponseMetadata) || null));
	});
}
function el(tag, attrs, ...kids) {
	const n = document.createElement(tag);
	for (const [k, v] of Object.entries(attrs || {})) { if (k === "class") n.className = v; else n.setAttribute(k, v); }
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
	const a = el("a", { href, target: "_blank", rel: "noreferrer" }, text);
	a.addEventListener("click", (e) => { e.preventDefault(); app.openLink(href); });
	return a;
}
`;

const style = `
:root { color-scheme: light dark; --fg: #1f2328; --muted: #6e7781; --line: #d0d7de; --accent: #a8329b; --bg: transparent; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --fg: #e6edf3; --muted: #8b949e; --line: #30363d; --accent: #d98ef5; } }
:root[data-theme="dark"] { --fg: #e6edf3; --muted: #8b949e; --line: #30363d; --accent: #d98ef5; }
* { box-sizing: border-box; }
body { margin: 0; padding: 12px 14px; font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--fg); background: var(--bg); }
h1 { font-size: 15px; margin: 0 0 2px; }
.muted { color: var(--muted); font-size: 12px; }
table { width: 100%; border-collapse: collapse; margin-top: 8px; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
th { font-weight: 600; font-size: 12px; color: var(--muted); }
.from { color: var(--muted); text-decoration: line-through; margin-right: 6px; }
.row { display: flex; gap: 8px; align-items: center; margin-top: 12px; flex-wrap: wrap; }
button { font: inherit; padding: 6px 14px; border-radius: 6px; border: 1px solid var(--line); background: transparent; color: var(--fg); cursor: pointer; }
button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
button:disabled { opacity: .6; cursor: default; }
.error { color: #cf222e; margin-top: 8px; }
a { color: var(--accent); }
h2 { font-size: 13px; margin: 0 0 6px; }
.numbers { display: flex; gap: 10px; flex-wrap: wrap; margin: 10px 0; }
.card { border: 1px solid var(--line); border-radius: 8px; padding: 8px 12px; min-width: 120px; }
.big { font-size: 22px; font-weight: 600; }
.block { margin-top: 14px; }
.bars { display: grid; gap: 4px; }
.barrow { display: grid; grid-template-columns: minmax(80px, 30%) 1fr auto; gap: 8px; align-items: center; font-size: 12px; }
.barlabel { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bartrack { background: color-mix(in srgb, var(--line) 40%, transparent); border-radius: 3px; height: 12px; }
.bar { background: var(--accent); border-radius: 3px; height: 12px; }
.barvalue { font-variant-numeric: tabular-nums; }
.text { white-space: pre-wrap; }
`;

function page(title: string, script: string): string {
	return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>${style}</style></head><body><div id="root"><p class="muted">Loading…</p></div><script>${bridge}\n${script}</script></body></html>`;
}

const recordList = page(
	'Records',
	`
const root = document.getElementById("root");
onResult((d, _meta, error) => {
	root.replaceChildren();
	if (error || !d) { root.append(el("p", { class: "error" }, error || "Nothing to show.")); return; }
	root.append(el("h1", {}, d.title || "Records"));
	root.append(el("div", { class: "muted" }, d.total !== undefined ? d.total + " in all" : ""));
	const cols = d.columns || [];
	const table = el("table", {}, el("thead", {}, el("tr", {}, ...cols.map((c) => el("th", {}, c.label)))));
	const body = el("tbody");
	for (const item of d.items || []) body.append(el("tr", {}, ...cols.map((c) => el("td", {}, shown(item[c.field])))));
	table.append(body);
	root.append(table);
	if (!(d.items || []).length) root.append(el("p", { class: "muted" }, "No records."));
	if (d.link) root.append(el("div", { class: "row" }, link(d.link, "Open in the app")));
});
`,
);

const recordDetail = page(
	'Record',
	`
const root = document.getElementById("root");
onResult((record, meta, error) => {
	root.replaceChildren();
	// The labels come in _meta (for the widget only); the record itself is what the model reads.
	const d = meta && meta["sharable/display"];
	if (error || !d) { root.append(el("p", { class: "error" }, error || "Nothing to show.")); return; }
	root.append(el("h1", {}, d.title || "Record"));
	root.append(el("div", { class: "muted" }, d.recordTypeLabel || ""));
	const body = el("tbody");
	for (const f of d.fields || []) body.append(el("tr", {}, el("th", {}, f.label), el("td", {}, shown(f.value))));
	root.append(el("table", {}, body));
	if (d.link) root.append(el("div", { class: "row" }, link(d.link, "Open in the app")));
});
`,
);

const proposalReview = page(
	'Confirm this change',
	`
const root = document.getElementById("root");
const verbs = { create: "Add", update: "Change", delete: "Delete" };
onResult((d, meta, error) => {
	root.replaceChildren();
	if (error || !d) { root.append(el("p", { class: "error" }, error || "Nothing to show.")); return; }
	const p = d.proposal;
	if (!p) {
		root.append(el("h1", {}, d.saved || "Saved"));
		if (d.link) root.append(el("div", { class: "row" }, link(d.link, "Open in the app")));
		return;
	}
	const token = meta && meta["sharable/confirmToken"];
	root.append(el("h1", {}, p.operation === "action" ? p.action.label + (p.title !== p.action.label ? ": " + p.title : "") : verbs[p.operation] + " " + p.recordTypeLabel.toLowerCase() + ": " + p.title));
	root.append(el("div", { class: "muted" }, "Your assistant prepared this. Nothing is saved until you confirm."));
	if (p.origin && p.origin.reason) root.append(el("div", { class: "muted" }, p.origin.reason));
	if (p.changes.length) {
		const body = el("tbody");
		for (const c of p.changes) {
			const to = el("td", {});
			if (c.from !== undefined) to.append(el("span", { class: "from" }, c.from));
			to.append(c.to !== undefined ? c.to : "(empty)");
			body.append(el("tr", {}, el("th", {}, c.label), to));
		}
		root.append(el("table", {}, body));
	}
	const status = el("div", { class: "muted" });
	const err = el("div", { class: "error" });
	const yes = el("button", { class: "primary" }, p.operation === "delete" ? "Delete" : p.operation === "action" ? p.action.label : "Confirm");
	const no = el("button", {}, "Not now");
	const actions = el("div", { class: "row" }, yes, no);
	root.append(actions, status, err);
	const finish = (text) => { actions.remove(); status.textContent = text; };
	if (p.status !== "pending") { finish("This change was " + p.status + "."); return; }
	if (!token || !app.hasHost()) {
		actions.replaceChildren(link(d.confirmUrl, "Confirm in the app"));
		return;
	}
	async function decide(tool, done) {
		yes.disabled = no.disabled = true; err.textContent = "";
		try {
			const r = await app.callTool(tool, { proposal: p.id, token });
			if (r && r.isError) throw new Error((r.content || []).map((c) => c.text || "").join(" ") || "That didn't work.");
			finish(done);
		} catch (e) {
			yes.disabled = no.disabled = false;
			err.textContent = e && e.message ? e.message : String(e);
		}
	}
	yes.addEventListener("click", () => decide("confirm_proposal", p.operation === "delete" ? "Deleted." : p.operation === "action" ? "Done." : "Saved."));
	no.addEventListener("click", () => decide("dismiss_proposal", "Not saved."));
});
window.addEventListener("sharable:nohost", () => {
	if (root.textContent === "Loading…") root.replaceChildren(el("p", { class: "muted" }, "This card needs a chat app that shows MCP App widgets."));
});
`,
);

/**
 * A dashboard (§10.3 `page`): numbers, charts drawn as bars, tables, text, and the lists it shows as links. The
 * result carries everything, worked out for the person; nothing is fetched.
 */
const dashboard = page(
	'Dashboard',
	`
const root = document.getElementById("root");
const fmt = (v) => typeof v === "number" ? v.toLocaleString(undefined, { maximumFractionDigits: 2 }) : shown(v);
function bars(b) {
	const cols = b.columns || [];
	const label = cols[0];
	const measures = cols.slice(1).length ? cols.slice(1) : cols;
	const m = measures[0];
	const rows = (b.rows || []).slice(0, 24);
	const max = Math.max(1, ...rows.map((r) => Math.abs(Number(r[m]) || 0)));
	const wrap = el("div", { class: "bars" });
	for (const r of rows) {
		const v = Number(r[m]) || 0;
		const bar = el("div", { class: "bar" });
		bar.style.width = Math.max(1, Math.round((Math.abs(v) / max) * 100)) + "%";
		wrap.append(el("div", { class: "barrow" }, el("span", { class: "barlabel" }, shown(r[label])), el("div", { class: "bartrack" }, bar), el("span", { class: "barvalue" }, fmt(r[m]))));
	}
	if (!rows.length) wrap.append(el("p", { class: "muted" }, "Nothing to show yet."));
	return wrap;
}
function table(b) {
	const cols = b.columns || [];
	const t = el("table", {}, el("thead", {}, el("tr", {}, ...cols.map((c) => el("th", {}, c)))));
	const body = el("tbody");
	for (const r of (b.rows || []).slice(0, 50)) body.append(el("tr", {}, ...cols.map((c) => el("td", {}, fmt(r[c])))));
	t.append(body);
	return t;
}
onResult((d, _meta, error) => {
	root.replaceChildren();
	if (error || !d) { root.append(el("p", { class: "error" }, error || "Nothing to show.")); return; }
	root.append(el("h1", {}, d.page || "Dashboard"));
	if (d.message) root.append(el("p", { class: "muted" }, d.message));
	const numbers = el("div", { class: "numbers" });
	for (const b of d.blocks || []) {
		if (b.kind === "number") numbers.append(el("div", { class: "card" }, el("div", { class: "muted" }, b.title || ""), el("div", { class: "big" }, b.value === null ? "—" : fmt(b.value))));
	}
	if (numbers.childElementCount) root.append(numbers);
	for (const b of d.blocks || []) {
		if (b.kind === "number") continue;
		const box = el("section", { class: "block" });
		if (b.title) box.append(el("h2", {}, b.title));
		if (b.kind === "table") box.append(table(b));
		else if (b.kind === "list") box.append(el("p", { class: "muted" }, "A list: open the app to see it."));
		else if (b.kind === "text") box.append(el("p", { class: "text" }, b.text || ""));
		else if (b.kind === "unavailable") box.append(el("p", { class: "muted" }, b.reason || "You can't see this."));
		else box.append(bars(b));
		root.append(box);
	}
	const href = d.link || (d.links && (d.links.preview || d.links.app));
	if (href) root.append(el("div", { class: "row" }, link(href, d.links && d.links.preview ? "Open the preview" : "Open in the app")));
});
window.addEventListener("sharable:nohost", () => {
	if (root.textContent === "Loading…") root.replaceChildren(el("p", { class: "muted" }, "This card needs a chat app that shows MCP App widgets."));
});
`,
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
		const read = (uri: string) => ({
			contents: [{ uri, mimeType: WIDGET_MIME_TYPE, text: HTML[name], _meta: resourceMeta() }],
		});
		const metadata = { title: name, mimeType: WIDGET_MIME_TYPE, _meta: resourceMeta() };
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
