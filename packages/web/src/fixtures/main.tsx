/**
 * The fixtures page (§7.9.10): the real App Runtime over the fixtures app. The address chooses the theme:
 * `?personality=playful&accent=rose&scheme=dark&rows=10000&empty=1`.
 */
import '@sharablework/ui/styles.css';
import type { AppTheme } from '@sharablework/metadata';
import { appSource } from '@sharablework/renderer';
import {
	AppRuntimeView,
	type NotificationItem,
	type NotificationsAdapter,
	type ShareAdapter,
	type ShareRequest,
} from '@sharablework/runtime';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router';
import { fixtureRuntime, installFakeApi, ROOT } from './app.ts';

const p = new URLSearchParams(location.search);
const theme: AppTheme = {
	personality: (p.get('personality') as AppTheme['personality']) ?? 'calm',
	...(p.get('accent') ? { accent: p.get('accent') ?? undefined } : {}),
	...(p.get('scheme') ? { colorScheme: p.get('scheme') as AppTheme['colorScheme'] } : {}),
};
installFakeApi({
	theme,
	rows: p.get('rows') ? Number(p.get('rows')) : undefined,
	empty: p.get('empty') === '1',
	latency: p.get('latency') ? Number(p.get('latency')) : undefined,
});
const runtime = fixtureRuntime(theme);
const source = appSource('demo', 'bookings');
/**
 * The bell (§11.6.7) with `?bell=1`: two notifications, one unread, kept here; marking read changes them. Off
 * otherwise, so screenshots stay as they are.
 */
const bellItems: NotificationItem[] = [
	{
		id: 'ntf_1',
		kind: 'shared',
		title: 'Ana Lopez shared Bookings › Harbour suite with you',
		body: 'Can you check the dates?',
		link: `${ROOT}/v/booking_list?sort=price:desc`,
		read: false,
		createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
	},
	{
		id: 'ntf_2',
		kind: 'request-approved',
		title: 'Ben Ito let you into Bookings',
		link: ROOT,
		read: true,
		createdAt: new Date(Date.now() - 26 * 3600_000).toISOString(),
	},
];
const notifications: NotificationsAdapter | undefined =
	p.get('bell') === '1'
		? {
				key: 'fixtures',
				list: async () => ({
					items: bellItems.map((n) => ({ ...n })),
					unread: bellItems.filter((n) => !n.read).length,
				}),
				markRead: async (ids) => {
					for (const n of bellItems) if (ids === 'all' || ids.includes(n.id)) n.read = true;
				},
			}
		: undefined;
/**
 * Share (§11.6.3) with `?share=1`: a stand-in for the server that keeps what was sent on `window.lastShare`, so a
 * test can check the screen and record that went out. Off otherwise, so screenshots stay as they are.
 */
const share: ShareAdapter | undefined =
	p.get('share') === '1'
		? {
				context: async () => ({
					builder: false,
					invite: 'teammates',
					levels: [
						{ value: 'view', label: 'Can view', guests: true },
						{ value: 'edit', label: 'Can edit', guests: false },
					],
				}),
				send: async (input: ShareRequest) => {
					(window as unknown as { lastShare: ShareRequest }).lastShare = input;
					return {
						results: input.people.map((person) =>
							person.endsWith('@outside.example')
								? {
										person,
										email: person,
										outcome: 'blocked' as const,
										reason: `${person} is outside, and only the people who build this app can add people from outside.`,
									}
								: { person, outcome: 'added' as const, emailed: true },
						),
					};
				},
			}
		: undefined;
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });

const el = document.getElementById('root');
if (!el) throw new Error('missing #root');
createRoot(el).render(
	<QueryClientProvider client={queryClient}>
		<BrowserRouter>
			<Routes>
				<Route
					path={`${ROOT}/*`}
					element={
						<AppRuntimeView runtime={runtime} source={source} root={ROOT} share={share} notifications={notifications} />
					}
				/>
			</Routes>
		</BrowserRouter>
	</QueryClientProvider>,
);
