/** The signed-in user and their workspaces, from /api/me. */

import { notifications } from '@mantine/notifications';
import { ApiError, api } from '@sharablework/renderer';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { syncAuthHint } from './auth-hint.ts';
import type { WorkspaceSurround } from './brand/surround.ts';
import { identifyGrowthUser } from './growth-telemetry.ts';

export interface Me {
	user: { id: string; name: string; email: string };
	workspaces: {
		id: string;
		slug: string;
		name: string;
		role: string;
		memberId: string;
		timeZone: string;
		surround?: WorkspaceSurround;
	}[];
	isPlatformAdmin?: boolean;
}

export function useMe() {
	return useQuery({
		queryKey: ['me'],
		queryFn: async () => {
			try {
				const me = await api.get<Me>('/api/me');
				syncAuthHint(true);
				identifyGrowthUser(me);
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
		try {
			await api.post('/api/auth/sign-out', {});
			syncAuthHint(false);
			qc.clear();
			window.location.assign('/');
		} catch (e) {
			notifications.show({
				color: 'red',
				title: "Couldn't sign out",
				message: e instanceof Error ? e.message : 'Please try again.',
			});
		}
	};
}

export function canBuild(role: string | undefined): boolean {
	return role === 'owner' || role === 'admin' || role === 'builder';
}
