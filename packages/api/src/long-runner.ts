/**
 * The long-run task (§9.7, ECS Fargate): fetch the automation's bundle and payload from their signed links, run it
 * like any function (a child process with an empty environment, so the links never reach customer code), and print
 * the result as one marked line for the API to read from the task's log.
 */
import { createHash } from 'node:crypto';
import { LONG_RUN_MARKER } from '@sharablework/platform-cloud';
import { createLocalFunctions } from '@sharablework/platform-local';

/** CloudWatch keeps log events up to 256 KB: the result stays well under. */
const MAX_RESULT = 200_000;

async function fetchText(url: string | undefined, what: string): Promise<string> {
	if (!url) throw new Error(`No ${what} link.`);
	const res = await fetch(url);
	if (!res.ok) throw new Error(`Couldn't fetch the ${what} (${res.status}).`);
	return res.text();
}

export function fitResult(result: { ok?: boolean; output?: unknown; error?: string; logs?: unknown[] }): string {
	let json = JSON.stringify(result);
	if (json.length <= MAX_RESULT) return json;
	const trimmed = { ...result, logs: (result.logs ?? []).slice(-100) };
	json = JSON.stringify(trimmed);
	if (json.length <= MAX_RESULT) return json;
	return JSON.stringify({
		ok: false,
		error: 'The run finished, but its result is too big to keep (over 200 KB). Return less, or write it to a table.',
		logs: (result.logs ?? []).slice(-20),
	});
}

async function main(): Promise<void> {
	const marker = process.env.SHARABLE_RUN_MARKER || LONG_RUN_MARKER;
	delete process.env.SHARABLE_RUN_MARKER;
	let result: { ok?: boolean; output?: unknown; error?: string; logs?: unknown[] };
	try {
		const code = await fetchText(process.env.SHARABLE_RUN_CODE_URL, 'code');
		const input = JSON.parse(await fetchText(process.env.SHARABLE_RUN_INPUT_URL, 'input'));
		const timeoutMs = Number(process.env.SHARABLE_RUN_TIMEOUT_MS) || 3_600_000;
		const fns = createLocalFunctions({ dir: '/tmp/sharable-long-run' });
		const ref = await fns.deploy({
			name: 'long-run',
			hash: createHash('sha256').update(code).digest('hex'),
			code,
			memoryMb: Number(process.env.SHARABLE_RUN_MEMORY_MB) || 2048,
			timeoutSeconds: Math.ceil(timeoutMs / 1000),
		});
		result = (await fns.invoke(ref, input, { timeoutMs })) as typeof result;
	} catch (e) {
		result = { ok: false, error: e instanceof Error ? e.message : String(e), logs: [] };
	}
	process.stdout.write(`\n${marker}${fitResult(result)}\n`);
}

if (process.argv[1]?.endsWith('long-runner.mjs') || process.argv[1]?.endsWith('long-runner.ts')) await main();
