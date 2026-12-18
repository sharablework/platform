/**
 * Branded OAuth connection button and Advanced options popover for external systems (starting with Salesforce).
 * Keeps the default path one click — white branded Salesforce button — while tucking sandbox and custom My Domain
 * configuration into a clean Advanced popover with explicit `https://` + subdomain + domain suffix structure.
 */
import { Box, Button, Group, Popover, Stack, Switch, Text, TextInput } from '@mantine/core';
import { IconPlugConnected, IconSettings } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import {
	formatSalesforceSite,
	isSalesforceSiteCustomized,
	parseSalesforceSite,
	type SalesforceSiteConfig,
	salesforceDisplayUrl,
	updateSalesforceSubdomain,
} from './salesforce-site.ts';

/** Official-silhouette Salesforce Cloud mark in Salesforce Cloud Blue (#00A1E0). */
export function SalesforceLogo({ size = 20 }: { size?: number }) {
	const height = Math.round((size * 45) / 64);
	return (
		<svg viewBox="0 0 64 45" width={size} height={height} aria-hidden="true" style={{ display: 'block', flex: 'none' }}>
			<g fill="#00A1E0">
				<circle cx="12.5" cy="23.5" r="11.5" />
				<circle cx="23.5" cy="14" r="13" />
				<circle cx="39" cy="15.5" r="11.5" />
				<circle cx="51.5" cy="22.5" r="11.5" />
				<circle cx="43" cy="29.5" r="9.5" />
				<circle cx="27.5" cy="31.5" r="12" />
				<circle cx="16" cy="28" r="9" />
			</g>
		</svg>
	);
}

/** Connector brand icon: Salesforce cloud logo for Salesforce, generic plug icon for other systems. */
export function ConnectorIcon({ connector, size = 16 }: { connector: string; size?: number }) {
	if (connector === 'salesforce') return <SalesforceLogo size={Math.round(size * 1.35)} />;
	return <IconPlugConnected size={size} />;
}

export interface ConnectorSiteMeta {
	label: string;
	placeholder: string;
	help: string;
}

export function OAuthConnectControls({
	connectorSlug,
	connectorLabel,
	siteMeta,
	initialSite,
	defaultSandbox = false,
	loading = false,
	waiting = false,
	size = 'xs',
	onConnect,
}: {
	connectorSlug: string;
	connectorLabel: string;
	siteMeta?: ConnectorSiteMeta;
	initialSite?: string;
	defaultSandbox?: boolean;
	loading?: boolean;
	waiting?: boolean;
	size?: 'xs' | 'sm';
	onConnect: (site?: string) => void;
}) {
	const isSalesforce = connectorSlug === 'salesforce';
	const storageKey = `sharable:site:${connectorSlug}`;
	const [advancedOpen, setAdvancedOpen] = useState(false);

	const [sfConfig, setSfConfig] = useState<SalesforceSiteConfig>(() => {
		const stored = initialSite ?? localStorage.getItem(storageKey) ?? '';
		if (stored) return parseSalesforceSite(stored);
		return { isSandbox: defaultSandbox, subdomain: '' };
	});
	const [otherSite, setOtherSite] = useState(() => initialSite ?? localStorage.getItem(storageKey) ?? '');

	// Keep sandbox default in sync when switching between Production and Sandbox tabs on ConnectionsPage.
	useEffect(() => {
		if (!isSalesforce) return;
		const stored = initialSite ?? localStorage.getItem(storageKey) ?? '';
		if (!stored) setSfConfig((prev) => (prev.subdomain ? prev : { isSandbox: defaultSandbox, subdomain: '' }));
	}, [defaultSandbox, isSalesforce, initialSite, storageKey]);

	const customized = isSalesforce ? isSalesforceSiteCustomized(sfConfig) : otherSite.trim().length > 0;
	const resolvedSite = isSalesforce ? formatSalesforceSite(sfConfig) : otherSite.trim();
	const busy = loading || waiting;

	const triggerConnect = () => {
		if (siteMeta || isSalesforce) {
			try {
				localStorage.setItem(storageKey, resolvedSite);
			} catch {
				// Ignore storage errors.
			}
		}
		onConnect(resolvedSite || undefined);
	};

	const suffix = sfConfig.isSandbox ? '.sandbox.my.salesforce.com' : '.my.salesforce.com';

	return (
		<Stack gap={6}>
			<Group gap="xs" wrap="wrap" align="center">
				<Button
					type="button"
					size={size}
					variant={isSalesforce ? 'default' : 'filled'}
					className={isSalesforce ? 'sharable-connect-btn-branded' : undefined}
					leftSection={<ConnectorIcon connector={connectorSlug} size={size === 'xs' ? 14 : 16} />}
					loading={busy}
					onClick={triggerConnect}
				>
					{waiting ? `Waiting for ${connectorLabel}…` : `Connect ${connectorLabel}`}
				</Button>
				{(siteMeta || isSalesforce) && (
					<Popover
						opened={advancedOpen}
						onChange={setAdvancedOpen}
						position="bottom-start"
						width={isSalesforce ? 364 : 320}
						shadow="md"
						withArrow
					>
						<Popover.Target>
							<Button
								type="button"
								size={size}
								variant={customized ? 'light' : 'subtle'}
								color={customized ? undefined : 'gray'}
								leftSection={<IconSettings size={14} />}
								disabled={busy}
								aria-label={`Advanced ${connectorLabel} options`}
								onClick={() => setAdvancedOpen((o) => !o)}
							>
								Advanced
							</Button>
						</Popover.Target>
						<Popover.Dropdown p="sm">
							{isSalesforce ? (
								<Stack gap="sm">
									<Group justify="space-between" align="center">
										<Text size="xs" fw={600}>
											Salesforce connection options
										</Text>
										{customized && (
											<Button
												type="button"
												size="compact-xs"
												variant="subtle"
												color="gray"
												onClick={() => setSfConfig({ isSandbox: false, subdomain: '' })}
											>
												Reset
											</Button>
										)}
									</Group>
									<Switch
										size="sm"
										label="Sandbox"
										description="Connect to a Salesforce sandbox instead of production"
										checked={sfConfig.isSandbox}
										onChange={(e) => {
											const nextSandbox = e.currentTarget.checked;
											setSfConfig((prev) => ({ ...prev, isSandbox: nextSandbox }));
										}}
									/>
									<Stack gap={4}>
										<Text size="xs" fw={500}>
											Custom domain (optional)
										</Text>
										<Text size="xs" c="dimmed">
											Leave blank for standard {sfConfig.isSandbox ? 'test.salesforce.com' : 'login.salesforce.com'}.
										</Text>
										<Box className="sharable-domain-input">
											<span className="sharable-domain-addon sharable-domain-prefix">https://</span>
											<input
												type="text"
												className="sharable-domain-field"
												aria-label="Salesforce subdomain"
												placeholder={sfConfig.isSandbox ? 'acme--dev' : 'acme'}
												value={sfConfig.subdomain}
												onChange={(e) =>
													setSfConfig(updateSalesforceSubdomain(e.currentTarget.value, sfConfig.isSandbox))
												}
												onKeyDown={(e) => {
													if (e.key === 'Enter') {
														e.preventDefault();
														setAdvancedOpen(false);
													}
												}}
												autoComplete="off"
												spellCheck={false}
											/>
											<span className="sharable-domain-addon sharable-domain-suffix">{suffix}</span>
										</Box>
										<Text size="xs" c="dimmed" truncate>
											Sign-in address: {salesforceDisplayUrl(sfConfig)}
										</Text>
									</Stack>
									<Group justify="flex-end">
										<Button type="button" size="xs" variant="light" onClick={() => setAdvancedOpen(false)}>
											Done
										</Button>
									</Group>
								</Stack>
							) : (
								<Stack gap="sm">
									<TextInput
										size="xs"
										label={siteMeta?.label}
										placeholder={siteMeta?.placeholder}
										description={siteMeta?.help}
										value={otherSite}
										onChange={(e) => setOtherSite(e.currentTarget.value)}
									/>
									<Group justify="flex-end">
										<Button type="button" size="xs" variant="light" onClick={() => setAdvancedOpen(false)}>
											Done
										</Button>
									</Group>
								</Stack>
							)}
						</Popover.Dropdown>
					</Popover>
				)}
			</Group>
			{customized && (
				<Text size="xs" c="dimmed" truncate>
					{isSalesforce ? `Using ${salesforceDisplayUrl(sfConfig)}` : `Using ${otherSite.trim()}`}
				</Text>
			)}
		</Stack>
	);
}
