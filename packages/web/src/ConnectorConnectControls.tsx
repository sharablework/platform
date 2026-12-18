/**
 * Generic, SDK-driven connection controls for external systems.
 * Renders branded connect buttons from `manifest.brand`, inline required fields directly in the form, and optional
 * structured fields (`boolean`, `domain`, `select`, `text`, `url`) inside a gear-icon Advanced popover — with zero
 * connector-specific code in `packages/web`.
 */
import { Box, Button, Group, Popover, Select, Stack, Switch, Text, TextInput } from '@mantine/core';
import { IconPlugConnected, IconSettings } from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import {
	applyDomainInput,
	areRequiredOptionsFilled,
	type ConnectOptionField,
	type ConnectOptionValues,
	type ConnectorBrand,
	defaultConnectOptions,
	hasCustomizedOptions,
	resolveFieldPresentation,
	seedOptionsFromLegacySite,
	splitConnectOptions,
	summarizeConnectOptions,
} from './connect-options.ts';

/** Connector brand icon driven by the SDK manifest's `brand.iconUrl`, falling back to a generic plug icon. */
export function ConnectorIcon({ brand, size = 16 }: { brand?: ConnectorBrand; size?: number }) {
	const url = brand?.iconUrl;
	if (url && /^(https:\/\/|data:image\/)/.test(url)) {
		return (
			<img
				src={url}
				alt=""
				aria-hidden="true"
				style={{
					width: Math.round(size * 1.3),
					height: size,
					objectFit: 'contain',
					display: 'block',
					flex: 'none',
				}}
			/>
		);
	}
	return <IconPlugConnected size={size} />;
}

export interface ConnectorSiteMeta {
	label: string;
	placeholder: string;
	help: string;
}

/** Generic renderer for a single SDK `ConnectOptionField`. */
export function ConnectOptionInput({
	field,
	values,
	onChange,
	onEnter,
	autoFocus,
}: {
	field: ConnectOptionField;
	values: ConnectOptionValues;
	onChange: (next: ConnectOptionValues) => void;
	onEnter?: () => void;
	autoFocus?: boolean;
}) {
	const pres = resolveFieldPresentation(field, values);
	if (pres.hidden) return null;

	if (field.kind === 'boolean') {
		return (
			<Switch
				size="sm"
				label={field.label}
				checked={Boolean(values[field.name])}
				onChange={(e) => onChange({ ...values, [field.name]: e.currentTarget.checked })}
			/>
		);
	}

	if (field.kind === 'domain') {
		const rawVal = values[field.name];
		const current = typeof rawVal === 'string' ? rawVal : '';
		return (
			<Stack gap={6}>
				<Text size="xs" fw={500}>
					{field.label}
				</Text>
				<Box className="sharable-domain-input">
					{pres.prefix && <span className="sharable-domain-addon sharable-domain-prefix">{pres.prefix}</span>}
					<input
						type="text"
						className="sharable-domain-field"
						aria-label={field.label}
						placeholder={pres.placeholder}
						value={current}
						onChange={(e) => onChange(applyDomainInput(field, e.currentTarget.value, values))}
						onKeyDown={(e) => {
							if (e.key === 'Enter' && onEnter) {
								e.preventDefault();
								onEnter();
							}
						}}
						autoComplete="off"
						spellCheck={false}
						data-autofocus={autoFocus || undefined}
					/>
					{pres.suffix && <span className="sharable-domain-addon sharable-domain-suffix">{pres.suffix}</span>}
				</Box>
			</Stack>
		);
	}

	if (field.kind === 'select') {
		const current = typeof values[field.name] === 'string' ? values[field.name] : null;
		return (
			<Select
				size="xs"
				label={field.label}
				data={field.options}
				value={current || null}
				onChange={(v) => onChange({ ...values, [field.name]: v ?? '' })}
				clearable={!field.required}
			/>
		);
	}

	const rawVal = values[field.name];
	const current = typeof rawVal === 'string' ? rawVal : '';
	return (
		<TextInput
			size="xs"
			type={field.kind === 'url' ? 'url' : 'text'}
			label={field.label}
			placeholder={pres.placeholder}
			value={current}
			onChange={(e) => onChange({ ...values, [field.name]: e.currentTarget.value })}
			onKeyDown={(e) => {
				if (e.key === 'Enter' && onEnter) {
					e.preventDefault();
					onEnter();
				}
			}}
			data-autofocus={autoFocus || undefined}
		/>
	);
}

/** Render a connector's `connectOptions` inline (used by API-key connection modals and cards). */
export function ConnectOptionsFieldList({
	fields,
	values,
	onChange,
	autoFocusFirst = false,
}: {
	fields: ConnectOptionField[];
	values: ConnectOptionValues;
	onChange: (next: ConnectOptionValues) => void;
	autoFocusFirst?: boolean;
}) {
	return (
		<>
			{fields.map((field, idx) => (
				<ConnectOptionInput
					key={field.name}
					field={field}
					values={values}
					onChange={onChange}
					autoFocus={autoFocusFirst && idx === 0}
				/>
			))}
		</>
	);
}

function readStoredOptions(key: string): Partial<ConnectOptionValues> | undefined {
	try {
		const raw = localStorage.getItem(key);
		if (!raw) return undefined;
		const parsed = JSON.parse(raw);
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			return parsed as Partial<ConnectOptionValues>;
		}
	} catch {
		// Ignore malformed or unavailable localStorage values.
	}
	return undefined;
}

export function OAuthConnectControls({
	connectorSlug,
	connectorLabel,
	connectOptions,
	brand,
	siteMeta,
	initialSite,
	defaultValues,
	loading = false,
	waiting = false,
	size = 'xs',
	onConnect,
}: {
	connectorSlug: string;
	connectorLabel: string;
	connectOptions?: ConnectOptionField[];
	brand?: ConnectorBrand;
	siteMeta?: ConnectorSiteMeta;
	initialSite?: string;
	defaultValues?: Partial<ConnectOptionValues>;
	loading?: boolean;
	waiting?: boolean;
	size?: 'xs' | 'sm';
	onConnect: (payload: { options?: ConnectOptionValues; site?: string }) => void;
}) {
	const fields = useMemo(() => connectOptions ?? [], [connectOptions]);
	const hasSdkOptions = fields.length > 0;
	const { inline, advanced } = useMemo(() => splitConnectOptions(fields), [fields]);
	const optionsStorageKey = `sharable:connect-options:${connectorSlug}`;
	const legacySiteKey = `sharable:site:${connectorSlug}`;

	const [advancedOpen, setAdvancedOpen] = useState(false);
	const [values, setValues] = useState<ConnectOptionValues>(() => {
		if (!hasSdkOptions) return {};
		const stored = readStoredOptions(optionsStorageKey);
		if (stored) return defaultConnectOptions(fields, stored);
		const fromInitial = seedOptionsFromLegacySite(fields, initialSite ?? localStorage.getItem(legacySiteKey));
		return defaultConnectOptions(fields, { ...defaultValues, ...fromInitial });
	});
	const [legacySite, setLegacySite] = useState(() => initialSite ?? localStorage.getItem(legacySiteKey) ?? '');

	// Sync when `connectOptions` arrive asynchronously after initial render, or when `defaultValues` changes (e.g. Sandbox tab).
	const fieldsSignature = fields.map((f) => f.name).join(',');
	const defaultSignature = JSON.stringify(defaultValues ?? {});
	useEffect(() => {
		if (!hasSdkOptions) return;
		const stored = readStoredOptions(optionsStorageKey);
		if (stored) {
			setValues(defaultConnectOptions(fields, stored));
			return;
		}
		const fromInitial = seedOptionsFromLegacySite(fields, initialSite ?? localStorage.getItem(legacySiteKey));
		const parsedDefaults = JSON.parse(defaultSignature) as Partial<ConnectOptionValues>;
		setValues(defaultConnectOptions(fields, { ...parsedDefaults, ...fromInitial }));
	}, [fieldsSignature, defaultSignature, hasSdkOptions, fields, optionsStorageKey, legacySiteKey, initialSite]);

	const customized = hasSdkOptions ? hasCustomizedOptions(fields, values) : legacySite.trim().length > 0;
	const summary = hasSdkOptions
		? summarizeConnectOptions(fields, values)
		: legacySite.trim()
			? legacySite.trim()
			: undefined;
	const canConnect = !hasSdkOptions || areRequiredOptionsFilled(fields, values);
	const busy = loading || waiting;
	const brandedLight = brand?.buttonStyle === 'branded-light';
	const showAdvanced = advanced.length > 0 || (!hasSdkOptions && Boolean(siteMeta));

	const triggerConnect = () => {
		if (hasSdkOptions) {
			try {
				localStorage.setItem(optionsStorageKey, JSON.stringify(values));
			} catch {
				// Ignore storage errors.
			}
			onConnect({ options: values });
			return;
		}
		const trimmed = legacySite.trim();
		if (siteMeta) {
			try {
				localStorage.setItem(legacySiteKey, trimmed);
			} catch {
				// Ignore storage errors.
			}
		}
		onConnect({ ...(trimmed ? { site: trimmed } : {}) });
	};

	return (
		<Stack gap={6}>
			{inline.length > 0 && (
				<Stack gap="xs">
					<ConnectOptionsFieldList fields={inline} values={values} onChange={setValues} />
				</Stack>
			)}
			<Group gap="xs" wrap="wrap" align="center">
				<Button
					type="button"
					size={size}
					variant={brandedLight ? 'default' : 'filled'}
					className={brandedLight ? 'sharable-connect-btn-branded' : undefined}
					leftSection={<ConnectorIcon brand={brand} size={size === 'xs' ? 14 : 16} />}
					loading={busy}
					disabled={!canConnect}
					onClick={triggerConnect}
				>
					{waiting ? `Waiting for ${connectorLabel}…` : `Connect ${connectorLabel}`}
				</Button>
				{showAdvanced && (
					<Popover
						opened={advancedOpen}
						onChange={setAdvancedOpen}
						position="bottom-start"
						width={364}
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
							<Stack gap="sm">
								<Text size="xs" fw={600}>
									{connectorLabel} connection options
								</Text>
								{hasSdkOptions ? (
									advanced.map((field) => (
										<ConnectOptionInput
											key={field.name}
											field={field}
											values={values}
											onChange={setValues}
											onEnter={() => setAdvancedOpen(false)}
										/>
									))
								) : (
									<TextInput
										size="xs"
										label={siteMeta?.label}
										placeholder={siteMeta?.placeholder}
										description={siteMeta?.help}
										value={legacySite}
										onChange={(e) => setLegacySite(e.currentTarget.value)}
									/>
								)}
								<Group justify="flex-end">
									<Button type="button" size="xs" variant="light" onClick={() => setAdvancedOpen(false)}>
										Done
									</Button>
								</Group>
							</Stack>
						</Popover.Dropdown>
					</Popover>
				)}
			</Group>
			{summary && (
				<Text size="xs" c="dimmed" truncate>
					Using {summary}
				</Text>
			)}
		</Stack>
	);
}
