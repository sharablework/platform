/**
 * Declarative Message & Document Templates (Phase 11c):
 *
 * Reusable Liquid-backed templates on an app (`AppDef.templates`) for:
 * - `email`: branded HTML + plain text emails sent through `MailPort` (SES / local outbox)
 * - `slack`: formatted Slack mrkdwn + Block Kit message payloads
 * - `document`: print/PDF-ready HTML documents (`@media print` styled)
 *
 * Rendered strictly over records fetched through `RecordsService.get()` so roles, scopes, row filters,
 * and data-rule masks always apply — templates can never leak restricted or masked data.
 */
import { checkTemplate } from '@sharablework/expressions';
import { z } from 'zod';
import { ApiName } from './fields.ts';
import type { PathError } from './problem.ts';
import type { DefinitionContext } from './validate.ts';

export const MESSAGE_TEMPLATE_KINDS = ['email', 'slack', 'document'] as const;
export const MessageTemplateKind = z.enum(MESSAGE_TEMPLATE_KINDS);
export type MessageTemplateKind = z.infer<typeof MessageTemplateKind>;

export const MessageTemplateDef = z
	.object({
		name: ApiName,
		label: z.string().min(1),
		kind: MessageTemplateKind,
		/** Data type whose records this template renders over. */
		recordType: z.string().min(1),
		/** Subject (email), headline (slack), or document title (Liquid template). */
		subject: z.string().min(1),
		/** Markdown / plain text body with Liquid expressions (`{{ title }}`, `{{ amount | currency }}`, …). */
		body: z.string().min(1),
		/** Optional email field name on `recordType` used as the default recipient for `email` templates. */
		toField: z.string().min(1).optional(),
	})
	.strict();
export type MessageTemplateDef = z.infer<typeof MessageTemplateDef>;

export function validateMessageTemplates(templates: MessageTemplateDef[], ctx: DefinitionContext): PathError[] {
	const errors: PathError[] = [];
	const seen = new Set<string>();
	templates.forEach((t, i) => {
		const at = `templates.${i}`;
		if (seen.has(t.name)) {
			errors.push({ path: `${at}.name`, code: 'duplicate', message: `Two templates are named '${t.name}'.` });
		}
		seen.add(t.name);
		const rt = ctx.recordType(t.recordType);
		if (!rt) {
			errors.push({
				path: `${at}.recordType`,
				code: 'unknown_record_type',
				message: `Template '${t.label}' uses unknown data type '${t.recordType}'.`,
			});
		} else {
			const table = ctx.table(rt.table);
			if (t.toField && table && !table.fields.some((f) => f.name === t.toField)) {
				errors.push({
					path: `${at}.toField`,
					code: 'unknown_field',
					message: `'${rt.pluralLabel}' has no field '${t.toField}' for email recipients.`,
				});
			}
		}
		const subj = checkTemplate(t.subject);
		if (!subj.valid) {
			errors.push({
				path: `${at}.subject`,
				code: 'invalid_template',
				message: subj.error ?? 'Invalid subject template.',
			});
		}
		const body = checkTemplate(t.body);
		if (!body.valid) {
			errors.push({ path: `${at}.body`, code: 'invalid_template', message: body.error ?? 'Invalid body template.' });
		}
	});
	return errors;
}
