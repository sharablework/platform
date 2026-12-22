import { Center, Loader } from '@mantine/core';
import { api } from '@sharablework/renderer';
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router';
import { AccessRequestPage } from './AccessRequestPage.tsx';
import {
	clearPendingSignUpContext,
	identifyUser,
	markSignUpTracked,
	readPendingSignUpContext,
	selectedPlanFromIntent,
	shouldTrackSignUpForUser,
	trackUserSignedUp,
	trackWorkspaceCreated,
} from './analytics.ts';
import { captureAttribution, readStoredAttribution, syncAttributionToBackend } from './attribution.ts';
import { BuildPage } from './BuildPage.tsx';
import { applySurround, DEFAULT_SURROUND } from './brand/surround.ts';
import { InvitePage } from './InvitePage.tsx';
import { Landing } from './Landing.tsx';
import { MigratePage } from './MigratePage.tsx';
import { OAuthCompletePage } from './OAuthCompletePage.tsx';
import { OAuthConsent } from './OAuthConsent.tsx';
import { OutboxPage } from './OutboxPage.tsx';
import { readPendingHandoff, readQueryHandoff, savePendingHandoff } from './pending-handoff.ts';
import { buildBillingTargetUrl, readPendingPlan, readQueryPlan, savePendingPlan } from './pending-plan.ts';
import { readPendingPrompt, readQueryPrompt, savePendingPrompt, stripQueryPrompt } from './pending-prompt.ts';
import { AppRuntimePage } from './runtime/AppRuntimePage.tsx';
import { ConfirmProposalPage } from './runtime/ConfirmProposal.tsx';
import { SignIn } from './SignIn.tsx';
import { useMe } from './session.tsx';
import { WorkspaceHome } from './WorkspaceHome.tsx';
import { Workspace } from './workspace/Workspace.tsx';

/**
 * A customer's own domain (§15.2): which public app it serves. Asked only of people who aren't signed in (nobody
 * signs in on a customer's domain), and answered by the API in one cached call.
 */
function useSite(enabled: boolean) {
	return useQuery({
		queryKey: ['site', window.location.hostname],
		enabled,
		retry: false,
		staleTime: Number.POSITIVE_INFINITY,
		queryFn: () =>
			api
				.get<{ workspace: string; app: string }>(
					`/api/sites/resolve?host=${encodeURIComponent(window.location.hostname)}`,
				)
				.catch(() => null),
	});
}

export function App() {
	const me = useMe();
	const location = useLocation();
	const navigate = useNavigate();
	const { pathname } = location;
	// Cross-subdomain marketing attribution (`sharable_attr` cookie + fallback UTM/sh_ch query params): capture on
	// first render before redirects, URL param stripping, or OAuth round-trips drop them.
	captureAttribution({ search: location.search, pathname });
	// Scanner handoff (`shareablework-scanner` → `app.sharable.work/migrate?handoff=…`): persist across sign-in/up.
	if (pathname === '/migrate' || pathname === '/sign-in' || pathname === '/sign-up') {
		const qHandoff = readQueryHandoff(location.search);
		if (qHandoff) savePendingHandoff(qHandoff);
	}
	// Pricing handoff (`sharable.work/pricing` → `app.sharable.work/sign-up?plan=pro&billing=annual` or `/billing`):
	// persist across sign-in/up so the owner lands directly on Workspace Billing ready to launch Checkout.
	if (pathname === '/billing' || pathname === '/sign-in' || pathname === '/sign-up' || pathname === '/') {
		const qPlan = readQueryPlan(location.search);
		if (qPlan) savePendingPlan(qPlan);
	}
	// Prompt handoff from the marketing site (sharable.work → app.sharable.work/sign-up?prompt=…): persist immediately
	// so SignIn, Landing, or a signed-in redirect sees it on first render, then strip `prompt` from the URL.
	const isEntryRoute = pathname === '/' || pathname === '/sign-in' || pathname === '/sign-up';
	if (isEntryRoute) {
		const queryPrompt = readQueryPrompt(location.search);
		if (queryPrompt) savePendingPrompt(queryPrompt);
	}
	useEffect(() => {
		if (!isEntryRoute) return;
		const cleaned = stripQueryPrompt(location);
		if (cleaned) navigate(cleaned, { replace: true });
	}, [isEntryRoute, location, navigate]);
	// Sync the workspace surround option onto `<html data-surround="…">` (default: Sunset Mist).
	const routeWs = /^\/w\/([^/]+)/.exec(pathname)?.[1];
	const activeSurround =
		me.data?.workspaces.find((w) => w.slug === routeWs || w.id === routeWs)?.surround ??
		me.data?.workspaces[0]?.surround ??
		DEFAULT_SURROUND;
	useEffect(() => {
		applySurround(activeSurround);
	}, [activeSurround]);
	// Identify the signed-in user in PostHog (stitching anonymous `sharable.work` sessions via cross-subdomain cookie),
	// emit first-time sign-up & personal workspace events, and persist fallback attribution to Postgres if needed.
	useEffect(() => {
		if (!me.data) return;
		const attr = readStoredAttribution() ?? captureAttribution();
		identifyUser(me.data, attr);
		const pendingSignUp = readPendingSignUpContext();
		if (shouldTrackSignUpForUser(me.data, pendingSignUp)) {
			markSignUpTracked(me.data.user.id);
			clearPendingSignUpContext();
			const fallbackPlan = selectedPlanFromIntent(readPendingPlan());
			const hadPendingPrompt = pendingSignUp?.hadPendingPrompt ?? Boolean(readPendingPrompt());
			const selectedPlan = pendingSignUp?.selectedPlan ?? fallbackPlan.selectedPlan;
			const selectedBilling = pendingSignUp?.selectedBilling ?? fallbackPlan.selectedBilling;
			trackUserSignedUp({
				hadPendingPrompt,
				...(selectedPlan ? { selectedPlan } : {}),
				...(selectedBilling ? { selectedBilling } : {}),
				...(pendingSignUp?.method ? { method: pendingSignUp.method } : {}),
				attribution: attr,
			});
			const firstWs = me.data.workspaces[0];
			if (firstWs) {
				trackWorkspaceCreated({
					workspaceId: firstWs.id,
					workspaceSlug: firstWs.slug,
					isPersonal: true,
					attribution: attr,
				});
			}
		}
		void syncAttributionToBackend(me.data.user.id, attr);
	}, [me.data]);
	const site = useSite(!me.isPending && !me.data);
	// An MCP client's authorization: sign in, then consent (§10.7).
	if (pathname === '/oauth/sign-in') return <SignIn oauth />;
	if (pathname === '/oauth/consent' && me.data) return <OAuthConsent />;
	// Popup OAuth callback completion for external system connections (Salesforce, …).
	if (pathname === '/oauth/connection-complete') return <OAuthCompletePage />;
	// An invitation (§11.6.4), signed in or not.
	if (pathname === '/invite') return <InvitePage />;
	// The local outbox: emails that would have gone out (development only).
	if (pathname === '/dev/outbox') return <OutboxPage />;
	if (me.isPending)
		return (
			<Center h="100vh">
				<Loader />
			</Center>
		);
	// An app shared with "Anyone with the link", or a public form on it, opens without signing in (§12.4); the page
	// asks for a sign-in if the app turns out not to be for everyone.
	if (!me.data && /^\/w\/[^/]+\/a\/[^/]+/.test(pathname))
		return (
			<Routes>
				<Route path="/w/:ws/a/:app/*" element={<AppRuntimePage visitor />} />
			</Routes>
		);
	// On a customer's domain, its app is the whole site.
	if (!me.data && site.isPending)
		return (
			<Center h="100vh">
				<Loader />
			</Center>
		);
	// A full load, so the site gets the app's own small bundle (§7.9.8).
	if (!me.data && site.data) {
		window.location.replace(`/w/${site.data.workspace}/a/${site.data.app}`);
		return null;
	}
	// Signed out: the landing page, its sign-in and sign-up pages, and sign-in in place for any other address.
	if (!me.data)
		return (
			<Routes>
				<Route path="/" element={<Landing />} />
				<Route path="/sign-up" element={<SignIn mode="up" />} />
				<Route path="/billing" element={<Navigate to={`/sign-in${location.search}`} replace />} />
				<Route path="*" element={<SignIn />} />
			</Routes>
		);
	const first = me.data.workspaces[0]?.slug;
	// The web start (§10.9): a scanner handoff, pricing plan intent, or prompt typed before signing in goes straight to its destination.
	const pendingHandoff = readPendingHandoff();
	const pendingPlan = readPendingPlan();
	const pending = readPendingPrompt();
	const home = first
		? pendingHandoff
			? `/w/${first}/migrate?handoff=${encodeURIComponent(pendingHandoff)}`
			: pendingPlan
				? buildBillingTargetUrl(first, pendingPlan)
				: pending
					? `/w/${first}/build?prompt=${encodeURIComponent(pending)}`
					: `/w/${first}`
		: undefined;
	// The build page clears it once it has started on it (rendering here may run twice).
	return (
		<Routes>
			<Route path="/" element={home ? <Navigate to={home} replace /> : <SignIn />} />
			<Route
				path="/billing"
				element={first ? <Navigate to={`/w/${first}/workspace/billing${location.search}`} replace /> : <SignIn />}
			/>
			<Route
				path="/migrate"
				element={first ? <Navigate to={`/w/${first}/migrate${location.search}`} replace /> : <SignIn />}
			/>
			{/* Signed in on the sign-in or sign-up page (an email link lands here): on to the work, or the idea. */}
			<Route path="/sign-in" element={<Navigate to={home ?? '/'} replace />} />
			<Route path="/sign-up" element={<Navigate to={home ?? '/'} replace />} />
			{/* One route, so the page stays mounted when a new conversation gets its address. */}
			<Route path="/w/:ws/build/:conversation?" element={<BuildPage />} />
			<Route path="/w/:ws/migrate" element={<MigratePage />} />
			<Route path="/w/:ws" element={<WorkspaceHome />} />
			<Route path="/w/:ws/requests/:id" element={<AccessRequestPage />} />
			<Route path="/w/:ws/workspace/*" element={<Workspace />} />
			<Route path="/w/:ws/studio/*" element={<StudioRedirect />} />
			<Route path="/w/:ws/a/:app/confirm/:id" element={<ConfirmProposalPage />} />
			<Route path="/w/:ws/a/:app/*" element={<AppRuntimePage />} />
			<Route path="/w/:ws/p/:app/*" element={<AppRuntimePage preview />} />
			<Route path="*" element={<NotFound />} />
		</Routes>
	);
}

/** Backwards-compatible redirect from legacy `/w/:ws/studio/*` bookmarks, emails and links. */
function StudioRedirect() {
	const { ws = '', '*': rest = '' } = useParams();
	const { search } = useLocation();
	const params = new URLSearchParams(search);
	const appMatch = /^apps\/([^/]+)(?:\/([^/]+))?$/.exec(rest);
	if (appMatch) {
		const [, app, sub] = appMatch;
		params.set('app', app);
		if (sub === 'files' || sub === 'explain' || sub === 'versions') params.set('panel', sub);
		else if (sub === 'api-keys' || sub === 'webhooks' || sub === 'domain') params.set('panel', 'connect');
		else if (sub === 'automations') params.set('inspect', '1');
		if (params.get('trail')) params.set('inspect', '1');
		return <Navigate to={`/w/${ws}/build?${params.toString()}`} replace />;
	}
	if (rest === 'apps') return <Navigate to={`/w/${ws}`} replace />;
	const target = rest ? `/w/${ws}/workspace/${rest}` : `/w/${ws}/workspace`;
	return <Navigate to={`${target}${search}`} replace />;
}

function NotFound() {
	const { ws } = useParams();
	return <Navigate to={ws ? `/w/${ws}` : '/'} replace />;
}
