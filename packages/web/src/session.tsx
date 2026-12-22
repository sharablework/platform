/** The signed-in user and their workspaces, from /api/me. */

import { ApiError, api } from '@sharablework/renderer';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { resetAnalytics } from './analytics.ts';
import { syncAuthHint } from './auth-hint.ts';
import type { WorkspaceSurround } from './brand/surround.ts';

export interface Me {
	user: { id: string; name: string; email: string; createdAt?: string };
	workspaces: {
		id: string;
		slug: string;
		name: string;
		role: string;
		memberId: string;
		timeZone: string;
		surround?: WorkspaceSurround;
		plan?: string;
		createdAt?: string;
	}[];
}

export function useMe() {
	return useQuery({
		queryKey: ['me'],
		queryFn: async () => {
			try {
				const me = await api.get<Me>('/api/me');
				syncAuthHint(true);
				return me;
			} catch (e) {
				if (e instanceof ApiError && e.status === 401) {
					syncAuthHint(false);
					return null;
				}
				throw e;
			}
		},
		staleTime: 60_000,
	});
}

export function useSignOut() {
	const qc = useQueryClient();
	return async () => {
		await api.post('/api/auth/sign-out', {});
		syncAuthHint(false);
		resetAnalytics();
		qc.clear();
		window.location.assign('/');
	};
}

export function canBuild(role: string | undefined): boolean {
	return role === 'owner' || role === 'admin' || role === 'builder';
}
