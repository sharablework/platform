/**
 * `fetch`-streaming Server-Sent Events (SSE) subscriber.
 * Unlike the browser's native `EventSource`, streaming over `fetch` supports custom
 * `Authorization: Bearer <jwt>` headers natively in browsers and Node.
 */
import type { EventSubscription, FetchLike, SharableRealtimeEvent, SubscribeEventsOptions } from './types.ts';

function parseSseChunk(buffer: string, onEvent: (event: SharableRealtimeEvent) => void): string {
	let remaining = buffer;
	for (;;) {
		const sepIdx = remaining.search(/\r?\n\r?\n/);
		if (sepIdx === -1) break;
		const match = /\r?\n\r?\n/.exec(remaining);
		const sepLen = match ? match[0].length : 2;
		const frame = remaining.slice(0, sepIdx);
		remaining = remaining.slice(sepIdx + sepLen);
		if (!frame.trim()) continue;

		let eventType = 'message';
		const dataLines: string[] = [];
		for (const rawLine of frame.split(/\r?\n/)) {
			if (!rawLine || rawLine.startsWith(':')) continue;
			const colon = rawLine.indexOf(':');
			const field = colon === -1 ? rawLine : rawLine.slice(0, colon);
			const value = colon === -1 ? '' : rawLine.slice(colon + 1).replace(/^ /, '');
			if (field === 'event') eventType = value || 'message';
			else if (field === 'data') dataLines.push(value);
		}
		if (dataLines.length === 0) continue;
		const raw = dataLines.join('\n');
		let data: unknown = raw;
		try {
			data = JSON.parse(raw);
		} catch {
			// keep raw string
		}
		onEvent({ type: eventType, data, raw });
	}
	return remaining;
}

export function subscribeEvents(
	url: string,
	getHeaders: () => Promise<Record<string, string>>,
	fetchImpl: FetchLike,
	onEvent: (event: SharableRealtimeEvent) => void,
	opts: SubscribeEventsOptions = {},
): EventSubscription {
	const controller = new AbortController();
	let closed = false;
	const baseDelay = opts.reconnectDelayMs ?? 1_000;

	const close = () => {
		if (closed) return;
		closed = true;
		controller.abort();
	};

	if (opts.signal) {
		if (opts.signal.aborted) {
			closed = true;
			return { close };
		}
		opts.signal.addEventListener('abort', close, { once: true });
	}

	const sleep = (ms: number) =>
		new Promise<void>((resolve) => {
			const timer = setTimeout(resolve, ms);
			controller.signal.addEventListener(
				'abort',
				() => {
					clearTimeout(timer);
					resolve();
				},
				{ once: true },
			);
		});

	void (async () => {
		let attempt = 0;
		while (!closed) {
			try {
				const headers = await getHeaders();
				const res = await fetchImpl(url, {
					method: 'GET',
					headers: { ...headers, accept: 'text/event-stream' },
					signal: controller.signal,
				});
				if (!res.ok || !res.body) {
					throw new Error(`SSE stream failed with HTTP ${res.status}`);
				}
				attempt = 0;
				opts.onOpen?.();

				const reader = res.body.getReader();
				const decoder = new TextDecoder();
				let buffer = '';
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					buffer += decoder.decode(value, { stream: true });
					buffer = parseSseChunk(buffer, onEvent);
				}
				buffer += decoder.decode();
				if (buffer.trim()) parseSseChunk(`${buffer}\n\n`, onEvent);
			} catch (err) {
				if (closed || controller.signal.aborted) break;
				opts.onError?.(err);
			}
			if (closed || baseDelay <= 0) break;
			const delay = Math.min(30_000, baseDelay * 2 ** Math.min(attempt, 5));
			attempt++;
			await sleep(delay);
		}
	})();

	return { close };
}
