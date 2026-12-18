/**
 * Salesforce describe → the uniform model (§4.7 type mapping). Field names become lower snake case for Sharable
 * (`StageName` → `stage_name`, `AccountId` → `account`, `Region__c` → `region`), with the native name in `source`.
 */
import type { CatalogField, CatalogObject } from '@sharablework/connector-sdk';
import { defaultFilterOps, type FieldType, toApiName } from '@sharablework/metadata';

export interface SfField {
	name: string;
	label: string;
	type: string;
	length?: number;
	precision?: number;
	scale?: number;
	nillable: boolean;
	createable: boolean;
	updateable: boolean;
	defaultedOnCreate: boolean;
	filterable: boolean;
	sortable: boolean;
	groupable?: boolean;
	aggregatable?: boolean;
	picklistValues?: { value: string; label: string; active: boolean }[];
	referenceTo?: string[];
	relationshipName?: string | null;
	nameField?: boolean;
	extraTypeInfo?: string | null;
	calculated?: boolean;
	autoNumber?: boolean;
	deprecatedAndHidden?: boolean;
	externalId?: boolean;
}

export interface SfDescribe {
	name: string;
	label: string;
	labelPlural: string;
	createable: boolean;
	updateable: boolean;
	deletable: boolean;
	queryable: boolean;
	fields: SfField[];
}

export interface SfGlobalObject {
	name: string;
	label: string;
	labelPlural: string;
	queryable: boolean;
	layoutable?: boolean;
	deprecatedAndHidden?: boolean;
	createable: boolean;
	updateable: boolean;
	deletable: boolean;
	custom?: boolean;
}

/** Objects worth offering: queryable, with layouts, not retired. */
export function listedObjects(sobjects: SfGlobalObject[]): CatalogObject[] {
	return sobjects
		.filter((o) => o.queryable && o.layoutable !== false && !o.deprecatedAndHidden)
		.map((o) => ({
			name: o.name,
			label: o.label,
			pluralLabel: o.labelPlural,
			capabilities: { create: o.createable, update: o.updateable, delete: o.deletable, query: true, aggregate: true },
		}));
}

const UNSUPPORTED = new Set(['address', 'location', 'base64', 'anyType', 'encryptedstring', 'complexvalue']);

function typeOf(f: SfField): FieldType | undefined {
	switch (f.type) {
		case 'id':
		case 'string':
			return 'text';
		case 'textarea':
			return f.extraTypeInfo === 'richtextarea' ? 'richText' : 'longText';
		case 'email':
			return 'email';
		case 'phone':
			return 'phone';
		case 'url':
			return 'url';
		case 'int':
		case 'double':
		case 'long':
			return 'number';
		case 'percent':
			return 'percent';
		case 'currency':
			return 'currency';
		case 'date':
			return 'date';
		case 'datetime':
			return 'datetime';
		case 'time':
			return 'time';
		case 'boolean':
			return 'boolean';
		case 'picklist':
		case 'combobox':
			return 'select';
		case 'multipicklist':
			return 'multiSelect';
		case 'reference':
			return 'reference';
		default:
			return undefined;
	}
}

/** Lower snake case names, unique within the object. */
function names(fields: SfField[]): Map<string, string> {
	const out = new Map<string, string>();
	const taken = new Set<string>();
	const base = (f: SfField) => {
		if (f.type === 'reference' && f.relationshipName) return toApiName(f.relationshipName.replace(/__r$/, ''));
		return toApiName(f.name.replace(/__c$/, ''));
	};
	// Standard fields first, so they keep the plain names.
	for (const f of [...fields].sort((a, b) => Number(a.name.endsWith('__c')) - Number(b.name.endsWith('__c')))) {
		let n = f.name === 'Id' ? 'salesforce_id' : base(f);
		if (taken.has(n)) n = toApiName(f.name);
		for (let i = 2; taken.has(n); i++) n = `${toApiName(f.name)}_${i}`;
		taken.add(n);
		out.set(f.name, n);
	}
	return out;
}

export function describeObject(d: SfDescribe, currencyCode?: string): CatalogObject {
	const live = d.fields.filter((f) => !f.deprecatedAndHidden);
	const named = names(live);
	const fields: CatalogField[] = [];
	const unsupportedFields: { name: string; type: string }[] = [];
	for (const f of live) {
		const type = typeOf(f);
		if (!type || UNSUPPORTED.has(f.type)) {
			unsupportedFields.push({ name: f.name, type: f.type });
			continue;
		}
		const readOnly = f.type === 'id' || f.autoNumber || f.calculated;
		const options =
			type === 'select' || type === 'multiSelect'
				? (f.picklistValues ?? []).filter((p) => p.active).map((p) => ({ value: p.value, label: p.label || p.value }))
				: undefined;
		const constraints = {
			...(type === 'text' && f.length ? { maxLength: f.length } : {}),
			...((type === 'number' || type === 'currency' || type === 'percent') && f.scale !== undefined
				? { scale: Math.min(f.scale, 10) }
				: {}),
			...(type === 'currency' && currencyCode ? { currencyCode } : {}),
			...(f.type === 'combobox' ? { allowCustom: true } : {}),
		};
		const role =
			f.type === 'id'
				? ('key' as const)
				: f.nameField
					? ('title' as const)
					: f.name === 'CreatedDate'
						? ('createdAt' as const)
						: f.name === 'LastModifiedDate'
							? ('updatedAt' as const)
							: f.name === 'OwnerId'
								? ('owner' as const)
								: f.name === 'StageName' || f.name === 'Status'
									? ('status' as const)
									: f.autoNumber
										? ('key' as const)
										: undefined;
		const filterOps = f.filterable ? defaultFilterOps(type) : [];
		fields.push({
			name: named.get(f.name) as string,
			label: f.label?.trim() || f.name,
			type,
			...(Object.keys(constraints).length ? { constraints } : {}),
			...(options && options.length ? { options } : {}),
			...(type === 'reference' && f.referenceTo?.length
				? { reference: { targets: f.referenceTo, cardinality: 'one' as const } }
				: {}),
			required: f.createable && !f.nillable && !f.defaultedOnCreate && f.type !== 'boolean',
			createable: Boolean(f.createable) && !readOnly,
			updateable: Boolean(f.updateable) && !readOnly,
			...(role ? { role } : {}),
			capabilities: {
				filter: filterOps,
				sort: f.sortable,
				search: f.filterable && (type === 'text' || type === 'email' || type === 'phone'),
				aggregate: Boolean(f.aggregatable ?? f.groupable),
			},
			...(type === 'email' || type === 'phone'
				? { classification: { level: 'confidential' as const, labels: ['pii'], source: 'suggested' as const } }
				: {}),
			source: { connector: 'salesforce', nativeName: f.name, nativeType: f.type },
		});
	}
	return {
		name: d.name,
		label: d.label,
		pluralLabel: d.labelPlural,
		capabilities: { create: d.createable, update: d.updateable, delete: d.deletable, query: true, aggregate: true },
		fields,
		...(unsupportedFields.length ? { unsupportedFields } : {}),
	};
}
