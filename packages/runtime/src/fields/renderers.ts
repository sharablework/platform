/**
 * Render functions in the browser (§9.4): each runs in its own Web Worker made from its script, after the worker's
 * network (fetch, XHR, sockets, importScripts, storage) is taken away. It gets the value, the record and the field,
 * and answers a `DisplayValue`, which is checked here before the app draws it with its own components. A render
 * that throws, answers nonsense or takes too long falls back to the usual display.
 */
import type { DisplaySegment, DisplayValue } from '@sharablework/metadata';
import { useEffect, useState } from 'react';

const PRELUDE = `"use strict";
(() => {
	const gone = ['fetch','XMLHttpRequest','WebSocket','EventSource','importScripts','indexedDB','caches',
		'BroadcastChannel','Worker','SharedWorker','WebTransport','RTCPeerConnection','Request','navigator',
		'FileReaderSync','WebAssembly','LockManager','locks','crypto','performance'];
	for (const name of gone) {
		let o = self;
		while (o) {
			try { delete o[name]; } catch {}
			try { Object.defineProperty(o, name, { value: undefined, configurable: false, writable: false }); } catch {}
			o = Object.getPrototypeOf(o);
		}
	}
})();
`;

const HANDLER = `
;(() => {
	const r = globalThis.__sharableRenderer;
	onmessage = (e) => {
		const m = e.data;
		try {
			if (!r || typeof r.render !== 'function') throw new Error('No renderer');
			const out = r.render({ value: m.value, record: m.record, field: m.field, now: new Date(m.now), timeZone: m.timeZone });
			postMessage({ id: m.id, out: JSON.parse(JSON.stringify(out)) });
		} catch (err) {
			postMessage({ id: m.id, error: String(err && err.message || err) });
		}
	};
})();
`;

const PRESENTATIONS = new Set(['text', 'badge', 'chip', 'link', 'avatar', 'progress']);
const TONES = new Set(['neutral', 'positive', 'warning', 'negative', 'info']);

/** What a render function answered, as a `DisplayValue` the app can draw, or undefined when it isn't one. */
export function checkDisplay(out: unknown): DisplayValue | undefined {
	const segs = (out as { segments?: unknown })?.segments;
	if (!Array.isArray(segs) || segs.length > 12) return undefined;
	const segments: DisplaySegment[] = [];
	for (const s of segs as Record<string, unknown>[]) {
		if (!s || typeof s.text !== 'string' || !PRESENTATIONS.has(String(s.presentation))) return undefined;
		const href =
			typeof s.href === 'string' && (/^https:\/\//.test(s.href) || /^\/[^/]/.test(s.href)) ? s.href : undefined;
		segments.push({
			text: s.text.slice(0, 200),
			presentation: s.presentation as DisplaySegment['presentation'],
			...(TONES.has(String(s.tone)) ? { tone: s.tone as DisplaySegment['tone'] } : {}),
			...(typeof s.color === 'string' && /^[a-z]+$/.test(s.color) ? { color: s.color } : {}),
			...(href ? { href } : {}),
			...(typeof s.value === 'number' ? { value: Math.max(0, Math.min(100, s.value)) } : {}),
		});
	}
	return { isEmpty: segments.length === 0, segments };
}

interface Pending {
	resolve: (d: DisplayValue | undefined) => void;
	timer: ReturnType<typeof setTimeout>;
}

interface Runner {
	post: (msg: unknown) => void;
	terminate: () => void;
	pending: Map<number, Pending>;
}

const runners = new Map<string, Runner>();
let seq = 0;

/**
 * Create an opaque-origin sandboxed iframe hosting the render Worker so render functions cannot share the
 * application's origin or cookies and have `connect-src 'none'`. Falls back to a standalone Worker outside DOM.
 */
function runnerFor(hash: string, code: string): Runner {
	let r = runners.get(hash);
	if (r) return r;
	const pending = new Map<number, Pending>();
	const handleMessage = (data: { id?: number; out?: unknown; error?: string }) => {
		if (typeof data?.id !== 'number') return;
		const p = pending.get(data.id);
		if (!p) return;
		pending.delete(data.id);
		clearTimeout(p.timer);
		p.resolve(data.error ? undefined : checkDisplay(data.out));
	};
	if (typeof document !== 'undefined' && document.body) {
		const iframe = document.createElement('iframe');
		iframe.setAttribute('sandbox', 'allow-scripts');
		iframe.style.display = 'none';
		const channel = new MessageChannel();
		channel.port1.onmessage = (e: MessageEvent) => handleMessage(e.data ?? {});
		const scriptJson = JSON.stringify(PRELUDE + code + HANDLER).replace(/<\/script/gi, '<\\/script');
		iframe.srcdoc = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'none'; script-src 'unsafe-inline' blob:"></head><body><script>
let port, worker;
const src = ${scriptJson};
const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
worker = new Worker(url);
URL.revokeObjectURL(url);
worker.onmessage = (e) => port && port.postMessage(e.data);
window.addEventListener('message', (e) => {
  if (e.data === 'init' && e.ports[0]) {
    port = e.ports[0];
    port.onmessage = (m) => worker.postMessage(m.data);
  }
});
</script></body></html>`;
		let ready = false;
		const queue: unknown[] = [];
		iframe.addEventListener('load', () => {
			iframe.contentWindow?.postMessage('init', '*', [channel.port2]);
			ready = true;
			for (const msg of queue.splice(0)) channel.port1.postMessage(msg);
		});
		document.body.appendChild(iframe);
		r = {
			post: (msg) => (ready ? channel.port1.postMessage(msg) : queue.push(msg)),
			terminate: () => {
				channel.port1.close();
				iframe.remove();
			},
			pending,
		};
	} else {
		const url = URL.createObjectURL(new Blob([PRELUDE, code, HANDLER], { type: 'text/javascript' }));
		const worker = new Worker(url);
		URL.revokeObjectURL(url);
		worker.onmessage = (e: MessageEvent<{ id: number; out?: unknown; error?: string }>) => handleMessage(e.data);
		r = {
			post: (msg) => worker.postMessage(msg),
			terminate: () => worker.terminate(),
			pending,
		};
	}
	runners.set(hash, r);
	return r;
}

const cache = new Map<string, DisplayValue | undefined>();

/** Run a render function; undefined means use the usual display. */
export function renderWith(
	script: { code: string; hash: string },
	ctx: {
		value: unknown;
		record: Record<string, unknown>;
		field: { name: string; label: string; type: string };
		timeZone: string;
	},
): Promise<DisplayValue | undefined> {
	const key = `${script.hash}|${ctx.field.name}|${JSON.stringify(ctx.value)}|${String(ctx.record.id ?? '')}|${String(ctx.record.version ?? '')}`;
	if (cache.has(key)) return Promise.resolve(cache.get(key));
	const w = runnerFor(script.hash, script.code);
	const id = ++seq;
	return new Promise((resolve) => {
		const timer = setTimeout(() => {
			// Terminate hung workers immediately so an infinite loop never freezes subsequent renders.
			runners.delete(script.hash);
			w.terminate();
			for (const [, p] of w.pending) {
				clearTimeout(p.timer);
				p.resolve(undefined);
			}
			w.pending.clear();
		}, 500);
		w.pending.set(id, {
			resolve: (d) => {
				if (cache.size > 5000) cache.clear();
				cache.set(key, d);
				resolve(d);
			},
			timer,
		});
		w.post({ id, ...ctx, now: Date.now() });
	});
}

/** A field's display through its render function, once it answers. */
export function useRendered(
	script: { code: string; hash: string } | undefined,
	ctx: {
		value: unknown;
		record?: Record<string, unknown>;
		field: { name: string; label: string; type: string };
		timeZone: string;
	},
): DisplayValue | undefined {
	const [d, setD] = useState<DisplayValue | undefined>(undefined);
	const record = ctx.record;
	const key = JSON.stringify([script?.hash, ctx.field.name, ctx.value, record?.id, record?.version]);
	// `key` stands for the inputs: the effect runs again when any of them changes.
	useEffect(() => {
		let live = true;
		setD(undefined);
		if (script && typeof Worker !== 'undefined')
			void renderWith(script, { ...ctx, record: record ?? {} }).then((r) => {
				if (live) setD(r);
			});
		return () => {
			live = false;
		};
	}, [key]);
	return d;
}
