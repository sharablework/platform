/**
 * Lightweight Studio-only browser diagnostics ring buffer.
 * Captures uncaught errors, unhandled promise rejections, and console.error calls—including errors
 * forwarded from same-origin preview iframes—so explicit opt-in session feedback reports include
 * actionable stack traces without making the user open DevTools.
 */

export interface CapturedError {
	at: string;
	kind: 'error' | 'unhandledrejection' | 'console';
	message: string;
	stack?: string;
}

export interface CollectedDiagnostics {
	url: string;
	viewport: { width: number; height: number };
	preview?: { width: number; height: number };
	activeScreen?: Record<string, unknown>;
	userAgent: string;
	consoleErrors: CapturedError[];
}

const PREVIEW_ERROR_MSG = 'sharable:preview-error';
const MAX_ENTRIES = 40;
const buffer: CapturedError[] = [];
let installed = false;

function push(entry: CapturedError) {
	buffer.push(entry);
	if (buffer.length > MAX_ENTRIES) buffer.splice(0, buffer.length - MAX_ENTRIES);
	// When running inside the Studio preview iframe, forward to the parent Studio window too.
	if (typeof window !== 'undefined' && window.parent && window.parent !== window) {
		try {
			window.parent.postMessage({ type: PREVIEW_ERROR_MSG, entry }, window.location.origin);
		} catch {
			// Cross-origin parent or detached frame: ignore.
		}
	}
}

function formatErrorArg(arg: unknown): { message: string; stack?: string } {
	if (arg instanceof Error) {
		return {
			message: `${arg.name}: ${arg.message}`.slice(0, 1500),
			...(arg.stack ? { stack: arg.stack.slice(0, 4000) } : {}),
		};
	}
	if (typeof arg === 'string') return { message: arg.slice(0, 1500) };
	try {
		return { message: JSON.stringify(arg).slice(0, 1500) };
	} catch {
		return { message: String(arg).slice(0, 1500) };
	}
}

export function installDiagnosticsCapture(): void {
	if (installed || typeof window === 'undefined') return;
	installed = true;

	window.addEventListener('error', (event) => {
		const err = event.error;
		const parsed = err instanceof Error ? formatErrorArg(err) : { message: String(event.message || 'Uncaught error') };
		push({
			at: new Date().toISOString(),
			kind: 'error',
			message: parsed.message,
			stack:
				parsed.stack ?? (event.filename ? `at ${event.filename}:${event.lineno ?? 0}:${event.colno ?? 0}` : undefined),
		});
	});

	window.addEventListener('unhandledrejection', (event) => {
		const parsed = formatErrorArg(event.reason ?? 'Unhandled promise rejection');
		push({
			at: new Date().toISOString(),
			kind: 'unhandledrejection',
			message: parsed.message,
			stack: parsed.stack,
		});
	});

	window.addEventListener('message', (event) => {
		if (event.origin !== window.location.origin) return;
		const data = event.data as { type?: string; entry?: CapturedError } | null;
		if (data?.type === PREVIEW_ERROR_MSG && data.entry && typeof data.entry.message === 'string') {
			buffer.push(data.entry);
			if (buffer.length > MAX_ENTRIES) buffer.splice(0, buffer.length - MAX_ENTRIES);
		}
	});

	const origError = console.error.bind(console);
	console.error = (...args: unknown[]) => {
		origError(...args);
		const firstErr = args.find((a): a is Error => a instanceof Error);
		const text = args
			.map((a) => formatErrorArg(a).message)
			.join(' ')
			.slice(0, 1500);
		push({
			at: new Date().toISOString(),
			kind: 'console',
			message: text || 'console.error',
			stack: firstErr?.stack?.slice(0, 4000),
		});
	};
}

export function recentConsoleErrors(): CapturedError[] {
	return [...buffer];
}

export function collectDiagnostics(
	opts: { activeScreen?: Record<string, unknown>; previewEl?: HTMLElement | null } = {},
): CollectedDiagnostics {
	const rect = opts.previewEl?.getBoundingClientRect();
	return {
		url: window.location.href,
		viewport: { width: window.innerWidth, height: window.innerHeight },
		...(rect && rect.width > 0 && rect.height > 0
			? { preview: { width: Math.round(rect.width), height: Math.round(rect.height) } }
			: {}),
		...(opts.activeScreen ? { activeScreen: opts.activeScreen } : {}),
		userAgent: navigator.userAgent,
		consoleErrors: recentConsoleErrors(),
	};
}
