/**
 * A shared app on its own (§7.7): the App Runtime and the UI kit, no Mantine, so the first view stays within its
 * budget (§7.9.8). Someone who must sign in first is handed to the Studio's bundle, which has the sign-in page.
 */
import '@sharablework/ui/styles.css';
import { ApiError, api, appSource, useAppRuntime } from '@sharablework/renderer';
import {
	type AccessRequestAdapter,
	type AccessRequestContext,
	AppLoading,
	AppProblem,
	AppRuntimeView,
	type ShareAdapter,
	type ShareContext,
	type ShareOutcome,
} from '@sharablework/runtime';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, useEffect, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes, useParams } from 'react-router';
import { notificationsAdapter } from './notifications-adapter.ts';

const queryClient = new QueryClient({
	defaultOptions: {
		queries: { staleTime: 15_000, retry: (n, e) => n < 2 && (e as { status?: number }).status === undefined },
	},
});

const el = document.getElementById('root');
if (!el) throw new Error('missing #root');
const root = createRoot(el);

/** Sign in first: swap this bundle for the Studio's, which shows the sign-in page and then this app. */
function toSignIn() {
	root.unmount();
	void import('./studio-entry.tsx');
}

/** Share from inside the app (§11.6.3), through the server's pipeline: it says what this person may give. */
function shareAdapter(ws: string, app: string, canBuild: boolean): ShareAdapter {
	const w = encodeURIComponent(ws);
	const a = encodeURIComponent(app);
	const base = `/api/w/${w}/apps/${a}/v1/_share`;
	const adminBase = `/api/admin/v1/w/${w}/apps/${a}`;
	return {
		context: () => api.get<ShareContext>(base),
		send: (input) => api.post<{ results: ShareOutcome[] }>(base, input),
		...(canBuild
			? {
					manage: {
						people: () => api.get(`${adminBase}/people`),
						requests: () => api.get(`${adminBase}/access-requests`),
						setLevel: (id, level) => api.patch(`${adminBase}/people/${encodeURIComponent(id)}`, { level }),
						remove: (id) => api.delete(`${adminBase}/people/${encodeURIComponent(id)}`),
						decide: (id, approve) => api.post(`${adminBase}/access-requests/${encodeURIComponent(id)}`, { approve }),
						removeRecord: (id) => api.delete(`${adminBase}/record-grants/${encodeURIComponent(id)}`),
					},
				}
			: {}),
	};
}

function SharedApp() {
	const { ws = '', app = '' } = useParams();
	const q = useAppRuntime(ws, app);
	const runtime = q.data;
	const source = useMemo(() => (runtime ? appSource(ws, runtime.app.slug) : undefined), [runtime, ws]);
	const share = useMemo(
		() => (runtime && !runtime.visitor ? shareAdapter(ws, app, Boolean(runtime.canBuild)) : undefined),
		[runtime, ws, app],
	);
	const requestAccess = useMemo<AccessRequestAdapter | undefined>(() => {
		if (!runtime || runtime.visitor || runtime.canBuild) return undefined;
		const url = `/api/access-requests/${encodeURIComponent(ws)}/${encodeURIComponent(runtime.app.slug)}`;
		return {
			context: () => api.get<AccessRequestContext>(url),
			send: (input) => api.post(url, input).then(() => undefined),
		};
	}, [runtime, ws]);
	// The bell, for anyone signed in (members and guests); not for anonymous visitors.
	const notifications = useMemo(() => (runtime?.signedIn ? notificationsAdapter(ws) : undefined), [runtime, ws]);
	const needsSignIn = q.error instanceof ApiError && (q.error.status === 401 || q.error.status === 404);
	useEffect(() => {
		if (needsSignIn) toSignIn();
	}, [needsSignIn]);
	useEffect(() => {
		if (!runtime) return;
		document.title = runtime.app.name;
		const logo = runtime.app.theme?.logo ?? runtime.brand?.logo;
		if (!logo || !/^(?:https?:\/\/|\/|data:image\/)/.test(logo)) return;
		for (const existing of document.head.querySelectorAll('link[rel="icon"]')) existing.remove();
		const link = document.createElement('link');
		link.rel = 'icon';
		link.href = logo;
		document.head.append(link);
	}, [runtime]);
	if (q.isPending || needsSignIn) return <AppLoading />;
	if (q.error || !runtime || !source) return <AppProblem title="This app can't open" message={q.error?.message} />;
	return (
		<AppRuntimeView
			runtime={runtime}
			source={source}
			root={`/w/${ws}/a/${app}`}
			homePath={runtime.visitor ? undefined : `/w/${ws}`}
			share={share}
			requestAccess={requestAccess}
			notifications={notifications}
		/>
	);
}

root.render(
	<StrictMode>
		<QueryClientProvider client={queryClient}>
			<BrowserRouter>
				<Routes>
					<Route path="/w/:ws/a/:app/*" element={<SharedApp />} />
				</Routes>
			</BrowserRouter>
		</QueryClientProvider>
	</StrictMode>,
);
