/**
 * Helpers for the Studio assistant availability check (`GET /api/admin/v1/w/:ws/assistant`).
 *
 * Separates a genuine `{ available: false }` reply from a failed request (401/403/404/5xx/network error) so the
 * Build page never falsely claims "This Sharable server has no AI model connected" when the status check failed.
 */
import { ApiError } from '@sharablework/renderer';

export type AssistantStatusState =
	| { kind: 'available' }
	| { kind: 'unavailable' }
	| { kind: 'error'; message: string; status?: number };

export function shouldRetryAssistantStatus(failureCount: number, error: unknown): boolean {
	if (failureCount >= 2) return false;
	const status = (error as { status?: number } | null | undefined)?.status;
	if (status === undefined) return true;
	return status === 429 || (status >= 500 && status < 600);
}

export function resolveAssistantStatus(query: {
	isError: boolean;
	error: unknown;
	data?: { available: boolean };
}): AssistantStatusState {
	if (query.isError) {
		const err = query.error;
		if (err instanceof ApiError) {
			const detail = err.problem.detail?.trim();
			if (detail) return { kind: 'error', message: detail, status: err.status };
			const title = err.problem.title?.trim();
			if (title && title !== 'Request failed') {
				return { kind: 'error', message: `${title} (HTTP ${err.status}).`, status: err.status };
			}
			return {
				kind: 'error',
				message: `The server returned an unexpected response (HTTP ${err.status}).`,
				status: err.status,
			};
		}
		if (err instanceof Error && err.message.trim()) {
			return { kind: 'error', message: err.message.trim() };
		}
		return { kind: 'error', message: 'Could not reach the Sharable server.' };
	}
	return query.data?.available ? { kind: 'available' } : { kind: 'unavailable' };
}
