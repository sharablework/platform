/** Client for the Studio assistant: a turn is a POST answered with server-sent events. */
import { ApiError } from './client.ts';

export interface ConnectPrompt {
	connector: string;
	connectorName: string;
	url: string;
	auth?: 'apiKey';
	environment?: string;
	site?: string;
}

export type AssistantEvent =
	| { type: 'conversation'; id: string; title: string }
	| { type: 'text'; delta: string }
	| {
			type: 'tool';
			id: string;
			name: string;
			title: string;
			detail?: string;
			readOnly?: boolean;
			status: 'running' | 'done' | 'error';
			message?: string;
	  }
	| { type: 'app'; app: string; preview: string }
	| { type: 'plan'; steps: string[] }
	| { type: 'connect'; connect: ConnectPrompt }
	| { type: 'suggestion'; text: string }
	| { type: 'done'; stopReason: string }
	| { type: 'error'; message: string };

export async function streamTurn(
	ws: string,
	body: { text: string; conversation?: string; app?: string },
	onEvent: (e: AssistantEvent) => void,
	signal?: AbortSignal,
): Promise<void> {
	const res = await fetch(`/api/admin/v1/w/${ws}/assistant/turn`, {
		method: 'POST',
		credentials: 'include',
		headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
		body: JSON.stringify(body),
		signal,
	});
	if (!res.ok || !res.body) {
		const problem = await res.json().catch(() => ({ title: res.statusText, status: res.status }));
		throw new ApiError(problem);
	}
	const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
	let buffer = '';
	for (;;) {
		const { value, done } = await reader.read();
		if (done) break;
		buffer += value;
		let i = buffer.indexOf('\n\n');
		while (i >= 0) {
			const chunk = buffer.slice(0, i);
			buffer = buffer.slice(i + 2);
			const data = chunk
				.split('\n')
				.filter((l) => l.startsWith('data: '))
				.map((l) => l.slice(6))
				.join('\n');
			if (data) onEvent(JSON.parse(data));
			i = buffer.indexOf('\n\n');
		}
	}
}
