/**
 * A UI component in its sandbox (§9.4): an iframe with an opaque origin (`sandbox="allow-scripts"`, no same-origin),
 * a policy that loads scripts only from the app and blocks every network call, and the bridge. Each call through the
 * bridge is checked against what the component declares, then made with the app's own API as the person viewing it.
 */
import { api } from '@sharablework/renderer';
import { notify, themeVars, useTheme } from '@sharablework/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useRuntimeEnv } from './env.tsx';
import { actionDisabledReason } from './permissions.ts';

type Capabilities = { data?: Record<string, string[]>; actions?: string[] };

const OPS: Record<string, string> = {
	'data.list': 'read',
	'data.get': 'read',
	'data.create': 'create',
	'data.update': 'update',
	'data.delete': 'delete',
};

/** Whether a bridge call is one the component declared: the operation on that data type, or that action. */
export function bridgeAllows(caps: Capabilities, method: string, args: unknown[]): string | undefined {
	if (method === 'functions.call') {
		const action = String(args[0] ?? '');
		return caps.actions?.includes(action) ? undefined : `This component didn't declare the action '${action}'.`;
	}
	const op = OPS[method];
	if (!op) return `Unknown call '${method}'.`;
	const rt = String(args[0] ?? '');
	return caps.data?.[rt]?.includes(op) ? undefined : `This component didn't declare '${op}' on '${rt}'.`;
}

function frameDocument(origin: string, code: string, nonce: string): string {
	const csp = [
		"default-src 'none'",
		`script-src ${origin}/component-runtime/ 'nonce-${nonce}'`,
		`style-src ${origin}/component-runtime/ 'unsafe-inline'`,
		`font-src ${origin}/component-runtime/ data:`,
		'img-src data: blob:',
		"connect-src 'none'",
		"form-action 'none'",
		"base-uri 'none'",
	].join('; ');
	return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<link rel="stylesheet" href="${origin}/component-runtime/runtime.css">
<style>html,body{margin:0;background:transparent}</style></head>
<body><div id="root"></div>
<script src="${origin}/component-runtime/runtime.js"></script>
<script nonce="${nonce}">${code.replace(/<\/script/gi, '<\\/script')}</script>
</body></html>`;
}

export function ComponentFrame({
	name,
	props,
	record,
	params,
	field,
	value,
	onChange,
	minHeight = 40,
}: {
	name: string;
	props?: Record<string, unknown>;
	record?: Record<string, unknown>;
	params?: Record<string, unknown>;
	/** As a field editor: the field, its value, and where a new value goes. */
	field?: Record<string, unknown>;
	value?: unknown;
	onChange?: (v: unknown) => void;
	/** The least height, e.g. most of the screen for a whole page. */
	minHeight?: number;
}) {
	const env = useRuntimeEnv();
	const navigate = useNavigate();
	const { theme, scheme } = useTheme();
	const frame = useRef<HTMLIFrameElement>(null);
	const [height, setHeight] = useState(Math.max(80, minHeight));
	const script = env.runtime.components?.[name];
	const doc = useMemo(() => {
		if (!script) return '';
		const nonce = crypto.getRandomValues(new Uint32Array(4)).join('');
		return frameDocument(window.location.origin, script.code, nonce);
	}, [script]);
	const init = useRef({ props, record, params, scheme, theme, field, value });
	init.current = { props, record, params, scheme, theme, field, value };
	const change = useRef(onChange);
	change.current = onChange;

	useEffect(() => {
		if (!script) return;
		const caps = script.capabilities;
		const base = env.source.base;
		const headers = env.source.as ? { headers: { 'sharable-preview-as': env.source.as } } : undefined;
		const answer = (id: number, r: { result?: unknown; error?: string }) =>
			frame.current?.contentWindow?.postMessage({ ul: 1, id, ...r }, '*');
		const onMessage = async (e: MessageEvent) => {
			// Only this frame's messages.
			if (!frame.current || e.source !== frame.current.contentWindow) return;
			const m = e.data as { ul?: number; id?: number; method?: string; args?: unknown[]; type?: string } & Record<
				string,
				unknown
			>;
			if (m?.ul !== 1) return;
			if (m.type === 'ready') {
				const i = init.current;
				const permissions = {
					recordTypes: Object.fromEntries(Object.entries(env.runtime.recordTypes).map(([k, rt]) => [k, rt.operations])),
					actions: (env.runtime.actions ?? []).filter((a) => !actionDisabledReason(a, env.runtime)).map((a) => a.name),
				};
				frame.current.contentWindow?.postMessage(
					{
						ul: 1,
						type: 'init',
						props: i.props ?? {},
						record: i.record,
						params: i.params ?? {},
						permissions,
						...(i.field ? { field: i.field, value: i.value ?? null } : {}),
						// The app's theme (§7.10) as the same variables the app uses, so a custom block looks native.
						theme: {
							colorScheme: i.scheme,
							primaryColor: i.theme.accent,
							resolved: i.theme,
							vars: themeVars(i.theme, i.scheme),
						},
					},
					'*',
				);
				return;
			}
			if (m.type === 'resize') {
				setHeight(Math.min(Math.max(Number(m.height) || 0, minHeight), 4000));
				return;
			}
			if (m.type === 'change') {
				// Only a field editor sets a value, and only its own field's.
				if (init.current.field) change.current?.(m.value ?? null);
				return;
			}
			if (m.type === 'notify') {
				notify(String(m.message ?? '').slice(0, 300));
				return;
			}
			if (m.type === 'navigate') {
				const to = m.to as { recordType?: string; id?: string; view?: string };
				if (to?.recordType && to.id && env.runtime.recordTypes[to.recordType])
					navigate(env.recordPath(to.recordType, to.id));
				else if (to?.view && env.runtime.views[to.view]) navigate(env.viewPath(to.view));
				return;
			}
			if (!m.id || !m.method) return;
			const args = Array.isArray(m.args) ? m.args : [];
			const refused = bridgeAllows(caps, m.method, args);
			if (refused) return answer(m.id, { error: refused });
			try {
				const rt = encodeURIComponent(String(args[0]));
				let result: unknown;
				switch (m.method) {
					case 'data.list': {
						const o = (args[1] ?? {}) as {
							filter?: unknown;
							sort?: { field: string; direction?: string }[];
							limit?: number;
						};
						const q = new URLSearchParams({ limit: String(Math.min(o.limit ?? 100, 500)) });
						if (o.filter) q.set('filter', JSON.stringify(o.filter));
						if (o.sort?.length)
							q.set('sort', o.sort.map((s) => `${s.direction === 'desc' ? '-' : ''}${s.field}`).join(','));
						result = (await api.get<{ items: unknown[] }>(`${base}/${rt}?${q}`, headers)).items;
						break;
					}
					case 'data.get':
						result = await api.get(`${base}/${rt}/${encodeURIComponent(String(args[1]))}`, headers);
						break;
					case 'data.create':
						result = await api.post(`${base}/${rt}`, args[1] ?? {}, headers);
						break;
					case 'data.update':
						result = await api.patch(`${base}/${rt}/${encodeURIComponent(String(args[1]))}`, args[2] ?? {}, headers);
						break;
					case 'data.delete':
						await api.delete(`${base}/${rt}/${encodeURIComponent(String(args[1]))}`, headers);
						break;
					case 'functions.call': {
						const o = (args[1] ?? {}) as { recordId?: string; input?: unknown };
						result = (await api.post<{ output?: unknown }>(`${base}/_actions/${rt}`, o, headers)).output;
						break;
					}
				}
				answer(m.id, { result });
			} catch (err) {
				answer(m.id, { error: (err as Error).message });
			}
		};
		window.addEventListener('message', onMessage);
		return () => window.removeEventListener('message', onMessage);
	}, [script, env, navigate, minHeight]);

	if (!script) return <p className="text-sm text-muted">This part isn't available.</p>;
	return (
		<div>
			<iframe
				ref={frame}
				title={name}
				sandbox="allow-scripts"
				srcDoc={doc}
				style={{ width: '100%', height, border: 0, display: 'block', colorScheme: scheme }}
			/>
		</div>
	);
}
