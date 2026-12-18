/**
 * Design mode: one field as this data type uses it, everywhere in the app (lists, record pages, forms, AI): its
 * label, help text, whether it's required or read-only, and when it shows or becomes required. The field's type and
 * choices belong to the table, in the Studio.
 */
import { Divider, Loader, Select, Stack, Switch, Text, Textarea, TextInput, Title } from '@mantine/core';
import type { RecordTypeDef, RecordTypeField } from '@sharablework/metadata';
import { FieldInput } from '../fields/FieldInput.tsx';
import { useRuntimeEnv } from '../fields/RuntimeContext.tsx';
import { CelCondition } from './ConditionBuilder.tsx';
import { TableFieldSettings } from './FieldSettings.tsx';
import { useDefinition } from './useDefinition.ts';

export function FieldPanel({
	ws,
	app,
	recordType,
	field,
}: {
	ws: string;
	app: string;
	recordType: string;
	field: string;
}) {
	const env = useRuntimeEnv();
	const { def, loading, save } = useDefinition<RecordTypeDef>(ws, app, 'recordType', recordType);
	const rt = env.runtime.recordTypes[recordType];
	const resolved = rt?.fields.find((f) => f.name === field);
	if (loading) return <Loader size="sm" />;
	const entry = def?.fields.find((f) => f.field === field);
	if (!def || !rt || !resolved || !entry) return <Text c="dimmed">This field can't be edited here.</Text>;

	const set = (patch: Partial<RecordTypeField>) =>
		save({
			fields: def.fields.map((f) => {
				if (f.field !== field) return f;
				const next = { ...f, ...patch };
				for (const [k, v] of Object.entries(patch)) if (v === undefined) delete (next as Record<string, unknown>)[k];
				return next;
			}),
		});
	const others = rt.fields.filter((f) => f.name !== field);
	const computed = resolved.computed;

	return (
		<Stack gap="md">
			<div>
				<Text size="xs" c="dimmed" tt="uppercase" fw={700}>
					Field · {rt.pluralLabel}
				</Text>
				<Title order={4}>{resolved.label}</Title>
				<Text size="xs" c="dimmed">
					These settings apply wherever {rt.pluralLabel} appear in this app.
				</Text>
			</div>
			<TextInput
				label="Label"
				defaultValue={entry.label ?? resolved.label}
				key={`label-${entry.label}`}
				onBlur={(e) => {
					const v = e.currentTarget.value.trim();
					if (v && v !== (entry.label ?? resolved.label)) set({ label: v });
				}}
			/>
			<Textarea
				label="Help text"
				description="Shown under the field in forms."
				autosize
				minRows={1}
				defaultValue={entry.helpText ?? ''}
				key={`help-${entry.helpText}`}
				onBlur={(e) => {
					const v = e.currentTarget.value.trim();
					if (v !== (entry.helpText ?? '')) set({ helpText: v || undefined });
				}}
			/>
			{!computed && (
				<>
					<Switch
						label="Required"
						description="It must be filled in to save."
						checked={Boolean(entry.required)}
						onChange={(e) => set({ required: e.currentTarget.checked || undefined })}
					/>
					<Switch
						label="Read only"
						description="People see it but can't change it."
						checked={Boolean(entry.readOnly)}
						onChange={(e) => set({ readOnly: e.currentTarget.checked || undefined })}
					/>
				</>
			)}
			<Divider />
			<Stack gap={6}>
				<Text size="sm" fw={500}>
					Show only when
				</Text>
				<CelCondition
					fields={others}
					value={entry.visibleWhen}
					emptyText="Always shown."
					addLabel="Only show it when…"
					onChange={(visibleWhen) => set({ visibleWhen })}
				/>
			</Stack>
			{!computed && (
				<Stack gap={6}>
					<Select
						label="New records start with"
						allowDeselect={false}
						value={
							entry.default?.kind === 'literal'
								? 'literal'
								: entry.default?.kind === 'context'
									? entry.default.ref
									: 'none'
						}
						data={[
							{ value: 'none', label: 'Nothing' },
							{ value: 'literal', label: 'A value I choose' },
							...(resolved.reference?.targets[0] === '@member'
								? [{ value: 'currentUser', label: 'The person adding it' }]
								: []),
							...(resolved.type === 'date' || resolved.type === 'datetime' ? [{ value: 'today', label: 'Today' }] : []),
						]}
						onChange={(v) =>
							set({
								default:
									v === 'none'
										? undefined
										: v === 'literal'
											? { kind: 'literal', value: resolved.type === 'boolean' ? false : '' }
											: { kind: 'context', ref: v as 'currentUser' | 'today' },
							})
						}
					/>
					{entry.default?.kind === 'literal' && (
						<FieldInput
							field={{ ...resolved, required: false }}
							value={entry.default.value}
							bare
							onChange={(value) => set({ default: { kind: 'literal', value: value as never } })}
						/>
					)}
				</Stack>
			)}
			{!computed && !entry.required && (
				<Stack gap={6}>
					<Text size="sm" fw={500}>
						Required when
					</Text>
					<CelCondition
						fields={others}
						value={entry.requiredWhen}
						emptyText="Never required."
						addLabel="Require it when…"
						onChange={(requiredWhen) => set({ requiredWhen })}
					/>
				</Stack>
			)}
			<Divider label="The field itself" labelPosition="left" />
			<TableFieldSettings ws={ws} app={app} table={rt.table.name} field={field} />
		</Stack>
	);
}
