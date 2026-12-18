/** The bell's server side (§11.6.7), for the app runtime, the workspace home and the Studio alike. */
import { api } from '@sharablework/renderer';
import type { NotificationItem, NotificationsAdapter } from '@sharablework/runtime';

export function notificationsAdapter(ws: string): NotificationsAdapter {
	const base = `/api/notifications/${encodeURIComponent(ws)}`;
	return {
		key: ws,
		list: () => api.get<{ items: NotificationItem[]; unread: number }>(base),
		markRead: (ids) => api.post(`${base}/read`, ids === 'all' ? { all: true } : { ids }),
	};
}
