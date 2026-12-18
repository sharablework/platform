/**
 * Popup-based OAuth flow for external system connections (Salesforce, Google Sheets, Airtable, …).
 *
 * Opening the popup synchronously inside the user's click handler keeps browser popup blockers from blocking it.
 * When the vendor finishes and redirects to `/api/connections/callback`, the callback redirects to our same-origin
 * `/oauth/connection-complete` route, which notifies the opener via `postMessage`, `BroadcastChannel`, and
 * `localStorage` (surviving IdPs whose COOP headers sever `window.opener`) and closes the popup.
 */

export const OAUTH_COMPLETE_PATH = '/oauth/connection-complete';
export const OAUTH_MESSAGE_TYPE = 'sharable:oauth-connect-complete';
export const OAUTH_CHANNEL = 'sharable:oauth-connect';
export const OAUTH_STORAGE_KEY = 'sharable:oauth-connect-result';

export interface OAuthPopupOutcome {
	attempt: string;
	connected?: string;
	connectError?: string;
	adminNeeded?: string;
}

export type OAuthPopupWaitResult = OAuthPopupOutcome | { cancelled: true };

/** Build the same-origin `returnTo` path for a popup OAuth attempt. */
export function popupReturnTo(attempt: string): string {
	return `${OAUTH_COMPLETE_PATH}?attempt=${encodeURIComponent(attempt)}`;
}

/**
 * Open a centered popup window synchronously in response to a click. Returns `null` if blocked by the browser,
 * in which case callers should fall back to full-page navigation.
 */
export function openOAuthPopup(label: string): Window | null {
	const width = 600;
	const height = 720;
	const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
	const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
	const features = [
		`width=${width}`,
		`height=${height}`,
		`left=${left}`,
		`top=${top}`,
		'popup=yes',
		'resizable=yes',
		'scrollbars=yes',
	].join(',');
	const popup = window.open('about:blank', 'sharable-oauth-connect', features);
	if (!popup) return null;
	try {
		const safeLabel = label.replace(/[<>&"']/g, '');
		popup.document.title = `Connecting ${safeLabel}…`;
		popup.document.body.innerHTML =
			'<div style="font-family:system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;color:#4b5563;font-size:14px;">' +
			`Opening ${safeLabel} sign-in…` +
			'</div>';
	} catch {
		// Ignore if the browser restricts writing to the blank popup document.
	}
	return popup;
}

/**
 * Wait for `/oauth/connection-complete` to report the result of `attempt`, or for the user to close the popup.
 */
export function waitForOAuthPopup(
	popup: Window,
	attempt: string,
): { promise: Promise<OAuthPopupWaitResult>; cancel: () => void } {
	let done = false;
	let cleanup = () => {};
	const promise = new Promise<OAuthPopupWaitResult>((resolve) => {
		let closedGrace: ReturnType<typeof setTimeout> | undefined;
		let channel: BroadcastChannel | undefined;

		const finish = (result: OAuthPopupWaitResult) => {
			if (done) return;
			done = true;
			cleanup();
			resolve(result);
		};

		const handlePayload = (data: unknown) => {
			if (!data || typeof data !== 'object') return;
			const d = data as Record<string, unknown>;
			if (d.type !== OAUTH_MESSAGE_TYPE || d.attempt !== attempt) return;
			finish({
				attempt,
				...(typeof d.connected === 'string' && d.connected ? { connected: d.connected } : {}),
				...(typeof d.connectError === 'string' && d.connectError ? { connectError: d.connectError } : {}),
				...(typeof d.adminNeeded === 'string' && d.adminNeeded ? { adminNeeded: d.adminNeeded } : {}),
			});
		};

		const onMessage = (e: MessageEvent) => {
			if (e.origin !== window.location.origin) return;
			handlePayload(e.data);
		};

		const onStorage = (e: StorageEvent) => {
			if (e.key !== OAUTH_STORAGE_KEY || !e.newValue) return;
			try {
				handlePayload(JSON.parse(e.newValue));
			} catch {
				// Ignore malformed values.
			}
		};

		window.addEventListener('message', onMessage);
		window.addEventListener('storage', onStorage);
		try {
			channel = new BroadcastChannel(OAUTH_CHANNEL);
			channel.onmessage = (e) => handlePayload(e.data);
		} catch {
			// BroadcastChannel unavailable; postMessage and storage cover it.
		}

		const poll = window.setInterval(() => {
			if (done) return;
			try {
				if (popup.closed && !closedGrace) {
					// Give any in-flight message or storage event a brief moment before treating as closed.
					closedGrace = setTimeout(() => finish({ cancelled: true }), 600);
				}
			} catch {
				// Ignore transient cross-origin window state checks.
			}
		}, 400);

		cleanup = () => {
			window.removeEventListener('message', onMessage);
			window.removeEventListener('storage', onStorage);
			window.clearInterval(poll);
			if (closedGrace) clearTimeout(closedGrace);
			try {
				channel?.close();
			} catch {
				// Ignore close errors.
			}
		};
	});

	return {
		promise,
		cancel: () => {
			if (done) return;
			done = true;
			cleanup();
		},
	};
}

/** Publish an OAuth outcome from `/oauth/connection-complete` back to the opener window. */
export function publishOAuthOutcome(outcome: OAuthPopupOutcome): void {
	const payload = { type: OAUTH_MESSAGE_TYPE, ...outcome };
	try {
		if (window.opener && !window.opener.closed) {
			window.opener.postMessage(payload, window.location.origin);
		}
	} catch {
		// Ignore if opener was severed by COOP.
	}
	try {
		const channel = new BroadcastChannel(OAUTH_CHANNEL);
		channel.postMessage(payload);
		channel.close();
	} catch {
		// Ignore if BroadcastChannel is unavailable.
	}
	try {
		localStorage.setItem(OAUTH_STORAGE_KEY, JSON.stringify({ ...payload, ts: Date.now() }));
		window.setTimeout(() => {
			try {
				localStorage.removeItem(OAUTH_STORAGE_KEY);
			} catch {
				// Ignore storage cleanup errors.
			}
		}, 1000);
	} catch {
		// Ignore if localStorage is unavailable.
	}
}
