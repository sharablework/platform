/**
 * Workspace Billing page (`/w/:ws/workspace/billing`):
 * Shows current plan, 14-day trial status, usage vs. limits, Annual/Monthly 4-tier cards,
 * Stripe Checkout & Billing Portal actions, recurring add-ons, and self-hosted mode notice.
 */
import {
	Alert,
	Badge,
	Box,
	Button,
	Card,
	Divider,
	Group,
	Loader,
	NumberInput,
	Paper,
	Progress,
	SegmentedControl,
	SimpleGrid,
	Stack,
	Switch,
	Text,
	ThemeIcon,
	Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { ApiError, api } from '@sharablework/renderer';
import {
	IconAlertTriangle,
	IconCheck,
	IconCreditCard,
	IconDeviceMobile,
	IconExternalLink,
	IconInfoCircle,
	IconMail,
	IconMessage,
	IconRocket,
	IconServer,
	IconSparkles,
	IconUsersPlus,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { trackCheckoutStarted, trackTrialStarted } from '../analytics.ts';
import { clearPendingPlan, readPendingPlan, readQueryPlan } from '../pending-plan.ts';

type BillingPlan = 'free' | 'pro' | 'business' | 'enterprise';
type BillingInterval = 'annual' | 'monthly';

interface BillingStatus {
	billingEnabled: boolean;
	mode: 'cloud' | 'self_hosted';
	canManage: boolean;
	plan: BillingPlan;
	billingInterval: BillingInterval | null;
	status: string;
	trial: {
		eligible: boolean;
		active: boolean;
		endsAt: string | null;
		usedAt: string | null;
		daysRemaining: number | null;
	};
	currentPeriodEnd: string | null;
	cancelAtPeriodEnd: boolean;
	hasSubscription: boolean;
	hasCustomer: boolean;
	extraBuilders: number;
	addons: {
		payments_flat: boolean;
		email_25k: number;
		sms_starter: boolean;
		sms_growth: boolean;
	};
	entitlements: {
		effectivePlan: BillingPlan;
		maxBuilders: number | null;
		maxWorkspaceUsers: number | null;
		maxApps: number | null;
		maxConnectors: number | null;
		includedEmailsPerMonth: number | null;
		includedSmsPerMonth: number;
		paymentsFlatCap: boolean;
	};
	usage: {
		builders: number;
		workspaceUsers: number;
		apps: number;
		connectors: number;
	};
	catalog: {
		plans: {
			id: BillingPlan;
			name: string;
			tagline: string;
			monthlyPriceUsd: number | null;
			annualMonthlyPriceUsd: number | null;
			annualTotalUsd: number | null;
			trialDays: number;
			highlights: string[];
		}[];
	};
}

function errText(err: unknown): string {
	if (err instanceof ApiError) return err.problem.detail ?? err.problem.title;
	if (err instanceof Error) return err.message;
	return 'Something went wrong.';
}

function formatDate(iso: string | null): string {
	if (!iso) return '';
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return '';
	return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function planLabel(plan: BillingPlan): string {
	switch (plan) {
		case 'free':
			return 'Free';
		case 'pro':
			return 'Pro';
		case 'business':
			return 'Business';
		case 'enterprise':
			return 'Enterprise';
	}
}

function statusBadgeProps(status: string, cancelAtPeriodEnd: boolean): { color: string; label: string } {
	if (status === 'trialing') return { color: 'indigo', label: '14-day free trial' };
	if (status === 'past_due') return { color: 'red', label: 'Payment past due' };
	if (status === 'canceled') return { color: 'gray', label: 'Canceled' };
	if (cancelAtPeriodEnd) return { color: 'orange', label: 'Cancels at period end' };
	return { color: 'teal', label: 'Active' };
}

function UsageRow({ label, used, limit }: { label: string; used: number; limit: number | null }) {
	const pct = limit === null ? 0 : limit === 0 ? 100 : Math.min(100, Math.round((used / limit) * 100));
	const over = limit !== null && used >= limit;
	return (
		<Stack gap={4}>
			<Group justify="space-between" gap="xs">
				<Text size="sm" fw={500}>
					{label}
				</Text>
				<Text size="sm" c={over ? 'red' : 'dimmed'} fw={over ? 600 : 400}>
					{used} / {limit === null ? 'Unlimited' : limit}
				</Text>
			</Group>
			{limit !== null && (
				<Progress value={pct} size="sm" radius="xl" color={over ? 'red' : pct >= 80 ? 'orange' : 'blue'} />
			)}
		</Stack>
	);
}

export function BillingPage({ ws }: { ws: string }) {
	const qc = useQueryClient();
	const location = useLocation();
	const navigate = useNavigate();

	const queryParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
	const checkoutParam = queryParams.get('checkout');
	const handoffIntent = useMemo(() => readQueryPlan(location.search) ?? readPendingPlan(), [location.search]);

	const [interval, setInterval] = useState<BillingInterval>(handoffIntent?.billing ?? 'annual');
	const [extraBuildersDraft, setExtraBuildersDraft] = useState<number>(0);
	const [emailPacksDraft, setEmailPacksDraft] = useState<number>(0);

	// Clear persisted marketing handoff once the owner has reached Workspace Billing.
	useEffect(() => {
		clearPendingPlan();
	}, []);

	useEffect(() => {
		if (handoffIntent?.billing) setInterval(handoffIntent.billing);
	}, [handoffIntent?.billing]);

	const billing = useQuery({
		queryKey: ['billing', ws],
		queryFn: () => api.get<BillingStatus>(`/api/w/${ws}/billing`),
	});

	useEffect(() => {
		if (!billing.data) return;
		setExtraBuildersDraft(billing.data.extraBuilders);
		setEmailPacksDraft(billing.data.addons.email_25k);
		if (billing.data.billingEnabled && billing.data.trial.active) {
			trackTrialStarted({
				workspace: ws,
				plan: billing.data.plan,
				billingCycle: billing.data.billingInterval,
				trialEndsAt: billing.data.trial.endsAt,
				trialKey: billing.data.trial.usedAt ?? billing.data.trial.endsAt ?? undefined,
			});
		}
	}, [billing.data, ws]);

	const checkout = useMutation({
		mutationFn: (vars: { plan: 'pro' | 'business'; billingInterval: BillingInterval }) =>
			api.post<{ url: string; kind: 'checkout' | 'portal'; trialApplied: boolean }>(
				`/api/w/${ws}/billing/checkout`,
				vars,
			),
		onSuccess: (res, vars) => {
			if (res.kind === 'checkout') {
				trackCheckoutStarted({
					workspace: ws,
					plan: vars.plan,
					billingCycle: vars.billingInterval,
					trialApplied: res.trialApplied,
				});
			}
			if (res.url) window.location.assign(res.url);
		},
		onError: (e) => notifications.show({ color: 'red', title: 'Could not start checkout', message: errText(e) }),
	});

	const portal = useMutation({
		mutationFn: () => api.post<{ url: string }>(`/api/w/${ws}/billing/portal`, {}),
		onSuccess: (res) => {
			if (res.url) window.location.assign(res.url);
		},
		onError: (e) => notifications.show({ color: 'red', title: 'Could not open Billing Portal', message: errText(e) }),
	});

	const updateAddons = useMutation({
		mutationFn: (patch: {
			extra_builders?: number;
			payments_flat?: boolean;
			email_25k?: number;
			sms_starter?: boolean;
			sms_growth?: boolean;
		}) => api.post<BillingStatus>(`/api/w/${ws}/billing/addons`, patch),
		onSuccess: (updated) => {
			qc.setQueryData(['billing', ws], updated);
			notifications.show({ color: 'teal', title: 'Add-ons updated', message: 'Your subscription has been updated.' });
		},
		onError: (e) => notifications.show({ color: 'red', title: 'Could not update add-ons', message: errText(e) }),
	});

	if (billing.isPending) {
		return (
			<Group justify="center" py="xl">
				<Loader size="sm" />
			</Group>
		);
	}

	if (billing.error) {
		return (
			<Alert color="red" icon={<IconAlertTriangle size={16} />} title="Could not load billing">
				{errText(billing.error)}
			</Alert>
		);
	}

	const data = billing.data;
	const badge = statusBadgeProps(data.status, data.cancelAtPeriodEnd);
	const canManagePaid = data.billingEnabled && data.canManage;
	const hasActivePaidSub =
		data.billingEnabled &&
		data.hasSubscription &&
		(data.plan === 'pro' || data.plan === 'business') &&
		(data.status === 'active' || data.status === 'trialing');
	const smsSelection = data.addons.sms_growth ? 'growth' : data.addons.sms_starter ? 'starter' : 'none';

	return (
		<Stack gap="xl">
			<Group justify="space-between" align="flex-start" wrap="wrap">
				<div>
					<Title order={2}>Billing &amp; plans</Title>
					<Text c="dimmed" size="sm" mt={2}>
						Manage your workspace subscription, 14-day free trial, invoices, and built-in service add-ons.
					</Text>
				</div>
				{canManagePaid && data.hasCustomer && (
					<Button
						variant="default"
						leftSection={<IconCreditCard size={15} />}
						rightSection={<IconExternalLink size={14} />}
						loading={portal.isPending}
						onClick={() => portal.mutate()}
					>
						Manage subscription &amp; invoices
					</Button>
				)}
			</Group>

			{/* Self-hosted unmetered notice */}
			{!data.billingEnabled && (
				<Alert color="blue" variant="light" icon={<IconServer size={16} />} title="Self-hosted mode — Unmetered">
					Stripe billing is not enabled on this instance (
					<Text span ff="monospace" size="xs">
						STRIPE_SECRET_KEY
					</Text>{' '}
					is unset). All features, apps, connectors, and seats are unmetered under FSL-1.1-ALv2. The Sharable Cloud
					tiers below are shown for reference.
				</Alert>
			)}

			{/* Admin (non-owner) notice */}
			{data.billingEnabled && !data.canManage && (
				<Alert color="gray" variant="light" icon={<IconInfoCircle size={16} />} title="Read-only billing view">
					Only workspace owners can start a trial, switch plans, manage add-ons, or open the Stripe Billing Portal.
				</Alert>
			)}

			{/* Post-checkout return banners */}
			{checkoutParam === 'success' && (
				<Alert
					color="teal"
					variant="light"
					icon={<IconCheck size={16} />}
					title="Subscription confirmed"
					withCloseButton
					onClose={() => navigate(location.pathname, { replace: true })}
				>
					Thanks for upgrading! Your workspace subscription is synced with Stripe. If your new plan hasn&apos;t appeared
					yet, refresh in a moment while the webhook finishes.
				</Alert>
			)}
			{checkoutParam === 'canceled' && (
				<Alert
					color="gray"
					variant="light"
					icon={<IconInfoCircle size={16} />}
					title="Checkout canceled"
					withCloseButton
					onClose={() => navigate(location.pathname, { replace: true })}
				>
					No changes were made to your workspace plan.
				</Alert>
			)}

			{/* Past-due warning */}
			{data.billingEnabled && data.status === 'past_due' && (
				<Alert
					color="red"
					variant="light"
					icon={<IconAlertTriangle size={16} />}
					title="Payment failed — action needed"
				>
					Your latest invoice failed to charge. Update your payment method in the Stripe Billing Portal to keep your{' '}
					{planLabel(data.plan)} features uninterrupted.
				</Alert>
			)}

			{/* Marketing pricing handoff callouts */}
			{handoffIntent?.intent === 'enterprise' && (
				<Alert
					color="violet"
					variant="light"
					icon={<IconSparkles size={16} />}
					title="Interested in Sharable Enterprise?"
				>
					<Group justify="space-between" align="center" wrap="wrap" gap="sm" mt={4}>
						<Text size="sm">
							Get unlimited builders, workspaces, Local Runtime Agents, SIEM export, data residency, and BAA.
						</Text>
						<Button
							size="xs"
							color="violet"
							component="a"
							href="mailto:sales@sharable.work?subject=Sharable%20Enterprise%20Inquiry"
						>
							Contact sales
						</Button>
					</Group>
				</Alert>
			)}

			{handoffIntent?.plan && data.billingEnabled && !data.hasSubscription && (
				<Paper withBorder radius="md" p="md" bg="var(--mantine-color-blue-light)">
					<Group justify="space-between" align="center" wrap="wrap" gap="md">
						<Group gap="sm" wrap="nowrap">
							<ThemeIcon size="lg" radius="md" variant="filled">
								<IconRocket size={18} />
							</ThemeIcon>
							<div>
								<Text fw={600} size="sm">
									Ready for Sharable {planLabel(handoffIntent.plan)} (
									{interval === 'annual' ? 'Annual billing' : 'Monthly billing'})
								</Text>
								<Text size="xs" c="dimmed">
									{data.trial.eligible
										? 'Includes a 14-day free trial. Cancel anytime before the trial ends.'
										: 'Continue to Stripe Checkout to activate your subscription.'}
								</Text>
							</div>
						</Group>
						<Button
							disabled={!canManagePaid}
							loading={checkout.isPending}
							onClick={() => checkout.mutate({ plan: handoffIntent.plan!, billingInterval: interval })}
						>
							{data.trial.eligible
								? `Start 14-day free trial (${planLabel(handoffIntent.plan)})`
								: `Upgrade to ${planLabel(handoffIntent.plan)}`}
						</Button>
					</Group>
				</Paper>
			)}

			{/* Current Plan & Usage Summary */}
			<Paper withBorder radius="md" p="lg">
				<SimpleGrid cols={{ base: 1, md: 2 }} spacing="xl">
					<Stack gap="xs">
						<Group gap="xs" wrap="wrap">
							<Text size="xs" fw={600} c="dimmed" tt="uppercase" style={{ letterSpacing: '0.04em' }}>
								Current plan
							</Text>
							<Badge variant="light" color={data.billingEnabled ? badge.color : 'blue'}>
								{data.billingEnabled ? badge.label : 'Self-hosted'}
							</Badge>
							{data.trial.active && data.trial.daysRemaining !== null && (
								<Badge variant="filled" color="indigo">
									{data.trial.daysRemaining} {data.trial.daysRemaining === 1 ? 'day' : 'days'} left in trial
								</Badge>
							)}
						</Group>
						<Title order={3}>
							{data.billingEnabled ? `Sharable ${planLabel(data.plan)}` : 'Self-hosted (Unmetered)'}
						</Title>
						{data.billingEnabled && (
							<Text size="sm" c="dimmed">
								{data.trial.active && data.trial.endsAt
									? `Free trial ends on ${formatDate(data.trial.endsAt)}.`
									: data.cancelAtPeriodEnd && data.currentPeriodEnd
										? `Access continues until ${formatDate(data.currentPeriodEnd)}, then reverts to Free.`
										: data.currentPeriodEnd
											? `Renews ${data.billingInterval === 'annual' ? 'annually' : 'monthly'} on ${formatDate(data.currentPeriodEnd)}.`
											: data.plan === 'free'
												? data.trial.eligible
													? 'Eligible for a one-time 14-day free trial on Pro or Business.'
													: 'Your workspace has already used its 14-day free trial.'
												: 'Custom enterprise agreement.'}
							</Text>
						)}
						{data.billingEnabled && data.entitlements.includedEmailsPerMonth !== null && (
							<Text size="xs" c="dimmed" mt={4}>
								Included messaging: <b>{data.entitlements.includedEmailsPerMonth.toLocaleString()} emails/mo</b>
								{data.entitlements.includedSmsPerMonth > 0
									? ` · ${data.entitlements.includedSmsPerMonth.toLocaleString()} SMS/mo`
									: ''}
								{data.entitlements.paymentsFlatCap ? ' · 0% platform fee (Payments Flat Cap)' : ''}
							</Text>
						)}
					</Stack>

					<Stack gap="sm">
						<Text size="xs" fw={600} c="dimmed" tt="uppercase" style={{ letterSpacing: '0.04em' }}>
							Workspace usage
						</Text>
						<UsageRow label="Builders" used={data.usage.builders} limit={data.entitlements.maxBuilders} />
						<UsageRow
							label="Workspace users"
							used={data.usage.workspaceUsers}
							limit={data.entitlements.maxWorkspaceUsers}
						/>
						<UsageRow label="Apps" used={data.usage.apps} limit={data.entitlements.maxApps} />
						<UsageRow
							label="Live / synced connectors"
							used={data.usage.connectors}
							limit={data.entitlements.maxConnectors}
						/>
					</Stack>
				</SimpleGrid>
			</Paper>

			{/* 4-Tier Plan Cards */}
			<Stack gap="md">
				<Group justify="space-between" align="center" wrap="wrap" gap="sm">
					<div>
						<Title order={3}>Plans</Title>
						<Text size="sm" c="dimmed">
							Start any paid tier with a 14-day free trial (once per workspace).
						</Text>
					</div>
					<Group gap="xs">
						<Badge variant="light" color="teal" size="sm">
							Save up to 23% annually
						</Badge>
						<SegmentedControl
							size="sm"
							value={interval}
							onChange={(v) => setInterval(v as BillingInterval)}
							data={[
								{ label: 'Annual', value: 'annual' },
								{ label: 'Monthly', value: 'monthly' },
							]}
						/>
					</Group>
				</Group>

				<SimpleGrid cols={{ base: 1, sm: 2, lg: 4 }} spacing="md">
					{data.catalog.plans.map((tier) => {
						const isCurrent = data.billingEnabled && data.plan === tier.id;
						const isHighlighted = handoffIntent?.plan === tier.id || (tier.id === 'pro' && !handoffIntent?.plan);
						const pricePerMonth = interval === 'annual' ? tier.annualMonthlyPriceUsd : tier.monthlyPriceUsd;
						const isSameInterval = isCurrent && data.billingInterval === interval;

						return (
							<Card
								key={tier.id}
								withBorder
								radius="md"
								padding="lg"
								style={{
									display: 'flex',
									flexDirection: 'column',
									borderColor: isHighlighted ? 'var(--mantine-primary-color-filled)' : undefined,
								}}
							>
								<Stack gap="sm" style={{ flex: 1 }}>
									<Group justify="space-between" align="center" wrap="nowrap">
										<Text fw={700} size="lg">
											{tier.name}
										</Text>
										{isCurrent ? (
											<Badge color="teal" variant="light">
												Current
											</Badge>
										) : tier.id === 'pro' ? (
											<Badge variant="light">Popular</Badge>
										) : null}
									</Group>

									<Box>
										{pricePerMonth === null ? (
											<Text fz={28} fw={700} lh={1.1}>
												Custom
											</Text>
										) : (
											<Group align="baseline" gap={4}>
												<Text fz={28} fw={700} lh={1.1}>
													${pricePerMonth}
												</Text>
												<Text size="sm" c="dimmed">
													/mo
												</Text>
											</Group>
										)}
										<Text size="xs" c="dimmed" mt={2} mih={18}>
											{pricePerMonth === 0
												? 'Free forever'
												: pricePerMonth === null
													? 'Admin-provisioned agreement'
													: interval === 'annual' && tier.annualTotalUsd
														? `Billed $${tier.annualTotalUsd.toLocaleString()}/year`
														: 'Billed monthly'}
										</Text>
									</Box>

									<Text size="xs" c="dimmed">
										{tier.tagline}
									</Text>

									<Divider my={4} />

									<Stack gap={6} style={{ flex: 1 }}>
										{tier.highlights.map((h) => (
											<Group key={h} gap={8} align="flex-start" wrap="nowrap">
												<IconCheck
													size={14}
													style={{ flex: 'none', marginTop: 3, color: 'var(--mantine-color-teal-6)' }}
												/>
												<Text size="xs" lh={1.4}>
													{h}
												</Text>
											</Group>
										))}
									</Stack>
								</Stack>

								<Box mt="md">
									{tier.id === 'free' ? (
										<Button fullWidth variant="default" disabled>
											{isCurrent ? 'Current plan' : 'Included free tier'}
										</Button>
									) : tier.id === 'enterprise' ? (
										<Button
											fullWidth
											variant="light"
											component="a"
											href="mailto:sales@sharable.work?subject=Sharable%20Enterprise%20Inquiry"
										>
											{isCurrent ? 'Contact account team' : 'Contact sales'}
										</Button>
									) : tier.id === 'pro' || tier.id === 'business' ? (
										(() => {
											const paidTier = tier.id;
											return (
												<Button
													fullWidth
													variant={isSameInterval ? 'default' : isHighlighted ? 'filled' : 'light'}
													disabled={!canManagePaid || isSameInterval}
													loading={checkout.isPending && checkout.variables?.plan === paidTier}
													onClick={() => checkout.mutate({ plan: paidTier, billingInterval: interval })}
												>
													{isSameInterval
														? 'Current plan'
														: data.hasSubscription
															? isCurrent
																? `Switch to ${interval}`
																: `Switch to ${tier.name}`
															: data.trial.eligible
																? 'Start 14-day free trial'
																: `Upgrade to ${tier.name}`}
												</Button>
											);
										})()
									) : null}
								</Box>
							</Card>
						);
					})}
				</SimpleGrid>
			</Stack>

			{/* Recurring Service Add-ons */}
			<Stack gap="md">
				<div>
					<Title order={3}>Built-in service add-ons</Title>
					<Text size="sm" c="dimmed">
						Optional recurring capacity add-ons attached directly to your active Pro or Business subscription.
					</Text>
				</div>

				{!hasActivePaidSub && data.billingEnabled && (
					<Alert color="gray" variant="light" icon={<IconInfoCircle size={16} />}>
						Start a Pro or Business subscription (including during your 14-day free trial) to add recurring add-ons.
					</Alert>
				)}

				<SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
					{/* Extra Builder Seats (Business) */}
					<Paper withBorder radius="md" p="md">
						<Group justify="space-between" align="flex-start" wrap="nowrap" gap="sm">
							<Group gap="sm" align="flex-start" wrap="nowrap">
								<ThemeIcon variant="light" size="md" radius="md">
									<IconUsersPlus size={16} />
								</ThemeIcon>
								<div>
									<Group gap="xs">
										<Text fw={600} size="sm">
											Extra Builder Seats
										</Text>
										<Badge size="xs" variant="light" color="gray">
											Business
										</Badge>
									</Group>
									<Text size="xs" c="dimmed">
										$10/mo per builder beyond the 15 included on Business.
									</Text>
								</div>
							</Group>
							<Group gap="xs" wrap="nowrap">
								<NumberInput
									size="xs"
									w={76}
									min={0}
									max={500}
									allowDecimal={false}
									aria-label="Extra builder seats"
									disabled={!hasActivePaidSub || !canManagePaid || data.plan !== 'business' || updateAddons.isPending}
									value={extraBuildersDraft}
									onChange={(v) => setExtraBuildersDraft(typeof v === 'number' ? v : 0)}
								/>
								<Button
									size="xs"
									variant="light"
									disabled={
										!hasActivePaidSub ||
										!canManagePaid ||
										data.plan !== 'business' ||
										extraBuildersDraft === data.extraBuilders
									}
									loading={updateAddons.isPending}
									onClick={() => updateAddons.mutate({ extra_builders: extraBuildersDraft })}
								>
									Save
								</Button>
							</Group>
						</Group>
					</Paper>

					{/* Payments Flat Cap */}
					<Paper withBorder radius="md" p="md">
						<Group justify="space-between" align="center" wrap="nowrap" gap="sm">
							<Group gap="sm" align="flex-start" wrap="nowrap">
								<ThemeIcon variant="light" size="md" radius="md" color="teal">
									<IconCreditCard size={16} />
								</ThemeIcon>
								<div>
									<Text fw={600} size="sm">
										Payments Flat Cap — $29/mo
									</Text>
									<Text size="xs" c="dimmed">
										0% Sharable platform fee on customer payments across your apps.
									</Text>
								</div>
							</Group>
							<Switch
								aria-label="Toggle Payments Flat Cap"
								checked={data.addons.payments_flat}
								disabled={!hasActivePaidSub || !canManagePaid || updateAddons.isPending}
								onChange={(e) => updateAddons.mutate({ payments_flat: e.currentTarget.checked })}
							/>
						</Group>
					</Paper>

					{/* Extra Email Pack */}
					<Paper withBorder radius="md" p="md">
						<Group justify="space-between" align="flex-start" wrap="nowrap" gap="sm">
							<Group gap="sm" align="flex-start" wrap="nowrap">
								<ThemeIcon variant="light" size="md" radius="md" color="blue">
									<IconMail size={16} />
								</ThemeIcon>
								<div>
									<Text fw={600} size="sm">
										Extra Email Pack — $10/mo per 25K
									</Text>
									<Text size="xs" c="dimmed">
										Add 25,000 outbound emails/mo per pack on top of your plan allowance.
									</Text>
								</div>
							</Group>
							<Group gap="xs" wrap="nowrap">
								<NumberInput
									size="xs"
									w={76}
									min={0}
									max={100}
									allowDecimal={false}
									aria-label="Extra 25K email packs"
									disabled={!hasActivePaidSub || !canManagePaid || updateAddons.isPending}
									value={emailPacksDraft}
									onChange={(v) => setEmailPacksDraft(typeof v === 'number' ? v : 0)}
								/>
								<Button
									size="xs"
									variant="light"
									disabled={!hasActivePaidSub || !canManagePaid || emailPacksDraft === data.addons.email_25k}
									loading={updateAddons.isPending}
									onClick={() => updateAddons.mutate({ email_25k: emailPacksDraft })}
								>
									Save
								</Button>
							</Group>
						</Group>
					</Paper>

					{/* SMS Starter / Growth */}
					<Paper withBorder radius="md" p="md">
						<Stack gap="xs">
							<Group gap="sm" align="flex-start" wrap="nowrap">
								<ThemeIcon variant="light" size="md" radius="md" color="violet">
									<IconMessage size={16} />
								</ThemeIcon>
								<div>
									<Text fw={600} size="sm">
										Outbound SMS Packs
									</Text>
									<Text size="xs" c="dimmed">
										SMS Starter ($15/mo · 1,000 SMS) or SMS Growth ($49/mo · 5,000 SMS).
									</Text>
								</div>
							</Group>
							<SegmentedControl
								size="xs"
								fullWidth
								disabled={!hasActivePaidSub || !canManagePaid || updateAddons.isPending}
								value={smsSelection}
								onChange={(v) => {
									if (v === 'none') updateAddons.mutate({ sms_starter: false, sms_growth: false });
									else if (v === 'starter') updateAddons.mutate({ sms_starter: true, sms_growth: false });
									else if (v === 'growth') updateAddons.mutate({ sms_starter: false, sms_growth: true });
								}}
								data={[
									{ label: 'Off', value: 'none' },
									{ label: 'Starter · $15/mo', value: 'starter' },
									{ label: 'Growth · $49/mo', value: 'growth' },
								]}
							/>
						</Stack>
					</Paper>
				</SimpleGrid>

				{/* Subtle coming-soon preview for Native Mobile & App Store tiers */}
				<Paper withBorder radius="md" p="sm" style={{ borderStyle: 'dashed' }}>
					<Group gap="sm" wrap="nowrap">
						<ThemeIcon variant="light" color="gray" size="md" radius="md">
							<IconDeviceMobile size={16} />
						</ThemeIcon>
						<Group gap="xs" wrap="wrap">
							<Text size="sm" fw={500}>
								Native Mobile &amp; App Store publishing
							</Text>
							<Badge size="xs" variant="light" color="gray">
								Coming soon
							</Badge>
							<Text size="xs" c="dimmed">
								iOS &amp; Android builds with App Store / Play Store distribution will be available as optional add-on
								tiers soon.
							</Text>
						</Group>
					</Group>
				</Paper>
			</Stack>
		</Stack>
	);
}
