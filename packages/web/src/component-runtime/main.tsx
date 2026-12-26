/**
 * The runtime of a UI component's sandboxed frame (§9.4): React and the Sharable UI kit at the app's versions, drawn
 * in the app's theme (§7.10), and the bridge to the app. Mantine stays for components written before the kit. The
 * frame has an opaque origin and no network; everything goes through `postMessage` to the page that holds it, which
 * checks each call against what the component declares and the person's own access.
 */
import * as Mantine from '@mantine/core';
import '../layers.css';
import '@mantine/core/styles.layer.css';
import { type AppTheme, resolveTheme, type WorkspaceBrand } from '@sharablework/metadata';
import * as UI from '@sharablework/ui';
import '@sharablework/ui/styles.css';
import React, { Component, type ReactNode, useEffect, useState } from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { createRoot } from 'react-dom/client';
import { mantineAccent } from '../brand/mantine.ts';

type Init = {
	props: Record<string, unknown>;
	record?: Record<string, unknown>;
	params: Record<string, unknown>;
	permissions?: {
		recordTypes: Record<string, { create: boolean; read: boolean; update: boolean; delete: boolean }>;
		actions: string[];
	};
	value?: unknown;
	field?: Record<string, unknown>;
	theme: {
		colorScheme: 'light' | 'dark';
		primaryColor: string;
		/** The app's theme (from an MCP widget), or the resolved one (from the app). */
		app?: AppTheme;
		resolved?: AppTheme;
		brand?: WorkspaceBrand;
	};
};

/**
 * How the frame talks to what holds it. In the app that is the page, by `postMessage`; in a chat app (an MCP App
 * widget) the widget's own script sets `__ulTransport` first, and turns these messages into MCP Apps calls.
 */
type Transport = { send(m: Record<string, unknown>): void; listen(fn: (m: unknown) => void): void };
const transport: Transport = ((globalThis as Record<string, unknown>).__ulTransport as Transport | undefined) ?? {
	send: (m) => window.parent.postMessage(m, '*'),
	listen: (fn) =>
		window.addEventListener('message', (e) => {
			if (e.source === window.parent) fn(e.data);
		}),
};
type Spec = { render: (p: unknown) => ReactNode };

let seq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
const post = (m: Record<string, unknown>) => transport.send({ ul: 1, ...m });

function call(method: string, ...args: unknown[]): Promise<unknown> {
	return new Promise((resolve, reject) => {
		const id = ++seq;
		pending.set(id, { resolve, reject });
		post({ id, method, args });
	});
}

const bridge = {
	data: {
		list: (rt: string, opts?: unknown) => call('data.list', rt, opts),
		get: (rt: string, id: string) => call('data.get', rt, id),
		create: (rt: string, values: unknown) => call('data.create', rt, values),
		update: (rt: string, id: string, values: unknown) => call('data.update', rt, id, values),
		delete: (rt: string, id: string) => call('data.delete', rt, id),
	},
	functions: { call: (action: string, opts?: unknown) => call('functions.call', action, opts) },
	navigate: (to: unknown) => post({ type: 'navigate', to }),
	notify: (message: string, tone?: string) => post({ type: 'notify', message, tone }),
	setValue: (value: unknown) => {
		if (init) init = { ...init, value };
		post({ type: 'change', value });
		changed();
	},
};

let spec: Spec | undefined;
let init: Init | undefined;
const listeners = new Set<() => void>();
const changed = () => {
	for (const l of listeners) l();
};

transport.listen((data) => {
	const m = data as { ul?: number; id?: number; result?: unknown; error?: string; type?: string } & Partial<Init>;
	if (m?.ul !== 1) return;
	if (m.id && pending.has(m.id)) {
		const p = pending.get(m.id);
		pending.delete(m.id);
		if (m.error) p?.reject(new Error(m.error));
		else p?.resolve(m.result);
		return;
	}
	if (m.type === 'init') {
		init = {
			props: m.props ?? {},
			record: m.record,
			params: m.params ?? {},
			permissions: m.permissions,
			value: m.value,
			field: m.field,
			theme: m.theme ?? { colorScheme: 'light', primaryColor: 'sharable' },
		};
		changed();
	}
});

class Boundary extends Component<{ children: ReactNode }, { error?: string }> {
	override state: { error?: string } = {};
	static getDerivedStateFromError(e: Error) {
		return { error: e.message };
	}
	override render() {
		return this.state.error ? (
			<p style={{ color: 'var(--ui-danger-text)', fontSize: 14 }}>This part couldn't show: {this.state.error}</p>
		) : (
			this.props.children
		);
	}
}

function Root() {
	const [, tick] = useState(0);
	useEffect(() => {
		const l = () => tick((n) => n + 1);
		listeners.add(l);
		return () => {
			listeners.delete(l);
		};
	}, []);
	if (!spec || !init) return null;
	const Render = spec.render as (p: Record<string, unknown>) => ReactNode;
	const theme = init.theme.app ?? init.theme.resolved ?? { accent: init.theme.primaryColor };
	// Mantine in the app's accent: the brand's berry unless the app (or its workspace) chose another.
	const accent = init.theme.app ? resolveTheme(init.theme.app, init.theme.brand).accent : theme.accent;
	return (
		<UI.AppRoot
			theme={theme}
			brand={init.theme.brand}
			scheme={init.theme.colorScheme}
			style={{ background: 'transparent', minHeight: 0 }}
		>
			<Mantine.MantineProvider
				theme={mantineAccent(accent ?? init.theme.primaryColor)}
				forceColorScheme={init.theme.colorScheme}
			>
				<Boundary>
					<Render
						bridge={bridge}
						props={init.props}
						record={init.record}
						params={init.params}
						permissions={init.permissions}
						value={init.value}
						field={init.field}
						theme={init.theme}
					/>
				</Boundary>
			</Mantine.MantineProvider>
		</UI.AppRoot>
	);
}

(globalThis as Record<string, unknown>).__sw = {
	React,
	jsxRuntime,
	UI,
	Mantine,
	start(s: Spec) {
		spec = s;
		changed();
	},
};

createRoot(document.getElementById('root') as HTMLElement).render(<Root />);
// Tell the page its height as it changes, so the frame fits.
new ResizeObserver(() => post({ type: 'resize', height: document.documentElement.scrollHeight })).observe(
	document.body,
);
post({ type: 'ready' });
