import { ApiError } from '@sharablework/renderer';
import { describe, expect, it } from 'vitest';
import { resolveAssistantStatus, shouldRetryAssistantStatus } from './assistant-status.ts';

describe('resolveAssistantStatus', () => {
	it('returns available when the server reports available: true', () => {
		expect(resolveAssistantStatus({ isError: false, error: null, data: { available: true } })).toEqual({
			kind: 'available',
		});
	});

	it('returns unavailable only when the request succeeded with available: false', () => {
		expect(resolveAssistantStatus({ isError: false, error: null, data: { available: false } })).toEqual({
			kind: 'unavailable',
		});
	});

	it('returns error with problem detail when ApiError includes detail', () => {
		const err = new ApiError({
			type: 'https://sharable.work/problems/unauthorized',
			title: 'Sign in required',
			status: 401,
			detail: 'Sign in to continue.',
		});
		expect(resolveAssistantStatus({ isError: true, error: err })).toEqual({
			kind: 'error',
			message: 'Sign in to continue.',
			status: 401,
		});
	});

	it('returns error with HTTP status for non-JSON errors like WAF 403 or ALB 502', () => {
		const err = new ApiError({ type: 'about:blank', title: 'Request failed', status: 403 });
		expect(resolveAssistantStatus({ isError: true, error: err })).toEqual({
			kind: 'error',
			message: 'The server returned an unexpected response (HTTP 403).',
			status: 403,
		});
	});

	it('returns error with title and status when problem has a specific title without detail', () => {
		const err = new ApiError({ type: 'about:blank', title: 'Bad Gateway', status: 502 });
		expect(resolveAssistantStatus({ isError: true, error: err })).toEqual({
			kind: 'error',
			message: 'Bad Gateway (HTTP 502).',
			status: 502,
		});
	});

	it('returns error for network errors and unknown throws', () => {
		expect(resolveAssistantStatus({ isError: true, error: new TypeError('Failed to fetch') })).toEqual({
			kind: 'error',
			message: 'Failed to fetch',
		});
		expect(resolveAssistantStatus({ isError: true, error: null })).toEqual({
			kind: 'error',
			message: 'Could not reach the Sharable server.',
		});
	});
});

describe('shouldRetryAssistantStatus', () => {
	it('retries network errors and transient 5xx / 429 responses up to 2 times', () => {
		expect(shouldRetryAssistantStatus(0, new TypeError('Failed to fetch'))).toBe(true);
		expect(shouldRetryAssistantStatus(1, new TypeError('Failed to fetch'))).toBe(true);
		expect(shouldRetryAssistantStatus(2, new TypeError('Failed to fetch'))).toBe(false);

		const badGateway = new ApiError({ type: 'about:blank', title: 'Bad Gateway', status: 502 });
		expect(shouldRetryAssistantStatus(0, badGateway)).toBe(true);
		expect(shouldRetryAssistantStatus(1, badGateway)).toBe(true);
		expect(shouldRetryAssistantStatus(2, badGateway)).toBe(false);

		const throttled = new ApiError({ type: 'about:blank', title: 'Too Many Requests', status: 429 });
		expect(shouldRetryAssistantStatus(0, throttled)).toBe(true);
	});

	it('does not retry permanent 4xx errors', () => {
		for (const status of [400, 401, 403, 404]) {
			const err = new ApiError({ type: 'about:blank', title: 'Client Error', status });
			expect(shouldRetryAssistantStatus(0, err)).toBe(false);
		}
	});
});
