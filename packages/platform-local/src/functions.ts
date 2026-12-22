/**
 * Functions locally (§9.7 "Locally"): each invocation runs the bundle in its own Node child process with the same
 * dispatcher shim as Lambda, an empty environment and a memory cap, and is killed at its timeout. The payload goes
 * in on stdin; the result comes back on stdout after a marker, so stray output can't forge it.
 */
import { spawn } from 'node:child_process';
import { access, mkdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type FunctionBundle, FunctionNotDeployedError, type FunctionsPort } from '@sharablework/platform';

const RUNNER = `
const fs = require('node:fs');
const file = process.argv[1];
const writeResult = (result) => {
	fs.writeSync(3, JSON.stringify(result));
	fs.closeSync(3);
};
// Remove Node builtin backdoor before customer bundle executes.
try { delete process.getBuiltinModule; } catch {}
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', async () => {
	let result;
	try {
		const mod = require(file);
		result = await mod.handler(JSON.parse(input));
	} catch (e) {
		result = { ok: false, error: e && e.message ? e.message : String(e), logs: [] };
	}
	writeResult(result);
	process.exit(0);
});
`;

export function createLocalFunctions(opts: { dir?: string } = {}): FunctionsPort {
	// Absolute: the child `require`s the file, and a relative path would read as a package name.
	const dir = resolve(opts.dir ?? join(tmpdir(), 'sharable-functions'));
	const memory = new Map<string, number>();
	return {
		async deploy(b: FunctionBundle) {
			await mkdir(dir, { recursive: true });
			const file = join(dir, `${b.hash}.cjs`);
			await writeFile(file, b.code);
			memory.set(file, b.memoryMb);
			return file;
		},
		async invoke(stored, payload, { timeoutMs }) {
			const ref = resolve(stored);
			try {
				await access(ref);
			} catch {
				throw new FunctionNotDeployedError(ref);
			}
			return new Promise((resolve, reject) => {
				const child = spawn(
					process.execPath,
					[`--max-old-space-size=${memory.get(ref) ?? memory.get(stored) ?? 512}`, '-e', RUNNER, ref],
					// No inherited environment; fd 3 carries the structured result privately (cannot be forged via stdout).
					{ env: {}, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] },
				);
				let resultJson = '';
				let err = '';
				const timer = setTimeout(() => {
					child.kill('SIGKILL');
					reject(new Error(`The function took longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped.`));
				}, timeoutMs);
				const resultStream = child.stdio[3];
				resultStream?.on('data', (c) => {
					resultJson += c;
				});
				child.stderr.on('data', (c) => {
					err += c;
				});
				child.on('error', (e) => {
					clearTimeout(timer);
					reject(e);
				});
				child.on('close', () => {
					clearTimeout(timer);
					if (!resultJson.trim())
						return reject(new Error(err.trim().split('\n').slice(-3).join(' ') || 'The function stopped.'));
					try {
						resolve(JSON.parse(resultJson.trim()));
					} catch (e) {
						reject(e);
					}
				});
				child.stdin.end(JSON.stringify(payload));
			});
		},
		async remove(stored) {
			const ref = resolve(stored);
			memory.delete(ref);
			memory.delete(stored);
			try {
				await unlink(ref);
			} catch (e) {
				if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') throw e;
			}
		},
	};
}
