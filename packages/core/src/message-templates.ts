/**
 * Declarative Message & Document Templates Service (Phase 11c):
 *
 * Renders Liquid templates (`email`, `slack`, `document`) strictly over records read through `RecordsService.get()`
 * (so roles, row filters, field exclusions, and masks always apply) and sends email templates via `host.mail`.
 */
import type { Db } from '@sharablework/database';
import { renderTemplate } from '@sharablework/expressions';
import { type MessageTemplateDef, ProblemError } from '@sharablework/metadata';
import type { Host } from '@sharablework/platform';
import { audit } from './audit.ts';
import { effectiveAudience } from './governance.ts';
import { admitted, isAppBuilder, listCounts } from './records/access.ts';
import type { RecordPrincipal, RecordsService } from './records/service.ts';
import { buttonColour } from './sharing-mail.ts';

export interface RenderedTemplate {
	name: string;
	kind: MessageTemplateDef['kind'];
	subject: string;
	text: string;
	html?: string;
	blocks?: Record<string, unknown>[];
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const esc = (s: string) =>
	s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Flatten `{ id, display }` references into display text for clean Liquid template output. */
function templateVars(record: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(record)) {
		if (
			v &&
			typeof v === 'object' &&
			!Array.isArray(v) &&
			'display' in v &&
			typeof (v as { display?: unknown }).display === 'string'
		) {
			out[k] = (v as { display: string }).display;
			out[`${k}_id`] = (v as { id?: unknown }).id;
		} else if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v && 'format' in v) {
			out[k] = (v as { value: unknown }).value;
		} else {
			out[k] = v;
		}
	}
	return out;
}

function renderEmailHtml(subject: string, bodyText: string, accent: string | undefined, appName: string): string {
	const color = buttonColour(accent);
	const paragraphs = bodyText
		.split(/\n{2,}/)
		.map((p) => p.trim())
		.filter(Boolean)
		.map(
			(p) =>
				`<p style="font-size:14px;line-height:1.55;margin:0 0 12px;color:#27272a;white-space:pre-line">${esc(p)}</p>`,
		)
		.join('\n');
	return `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#18181b">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;padding:28px;border-top:4px solid ${color}">
<h1 style="font-size:18px;margin:0 0 16px">${esc(subject)}</h1>
${paragraphs}
<p style="font-size:12px;color:#71717a;margin:20px 0 0">Sent from ${esc(appName)} via Sharable.</p>
</div></body></html>`;
}

function renderDocumentHtml(title: string, bodyText: string, accent: string | undefined, appName: string): string {
	const color = buttonColour(accent);
	const paragraphs = bodyText
		.split(/\n{2,}/)
		.map((p) => p.trim())
		.filter(Boolean)
		.map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`)
		.join('\n');
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
  body { margin: 0; padding: 40px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #18181b; background: #fff; }
  main { max-width: 720px; margin: 0 auto; }
  header { border-bottom: 2px solid ${color}; padding-bottom: 12px; margin-bottom: 24px; }
  h1 { font-size: 24px; margin: 0 0 4px; }
  .meta { font-size: 12px; color: #71717a; }
  p { font-size: 14px; line-height: 1.6; margin: 0 0 14px; }
  @media print { body { padding: 0; } }
</style></head><body><main>
<header><h1>${esc(title)}</h1><div class="meta">${esc(appName)}</div></header>
${paragraphs}
</main></body></html>`;
}

function renderSlackBlocks(subject: string, bodyText: string): Record<string, unknown>[] {
	return [
		{ type: 'header', text: { type: 'plain_text', text: subject.slice(0, 150) } },
		{ type: 'section', text: { type: 'mrkdwn', text: bodyText.slice(0, 3000) } },
	];
}

export class MessageTemplatesService {
	constructor(
		private readonly db: Db,
		private readonly host: Host,
		private readonly records: RecordsService,
	) {}

	private async loadApp(p: RecordPrincipal, appRef: string, draft: boolean) {
		return this.db.asMember(p).run(async (tx) => {
			const snap = await (await this.records.snapshot(tx, p, { app: appRef, draft })).withPolicies(tx, p.workspaceId);
			const app = snap.requireApp(appRef);
			if (draft && !isAppBuilder(p, app))
				throw new ProblemError('forbidden', 'Only builders of this app can use preview templates.');
			const surface = p.apiKey ? 'api' : 'ui';
			if (!admitted(p, app, effectiveAudience(snap, app, surface), listCounts(app))) {
				if (!p.memberId && !p.externalUserId) throw new ProblemError('unauthorized', 'Sign in to continue.');
				throw new ProblemError('forbidden', 'This app is not shared with you.');
			}
			return { app };
		});
	}

	async list(p: RecordPrincipal, appRef: string, opts: { draft?: boolean } = {}): Promise<MessageTemplateDef[]> {
		const { app } = await this.loadApp(p, appRef, Boolean(opts.draft));
		return app.templates ?? [];
	}

	/** Render a declarative template over one record (always fetched through `RecordsService.get`). */
	async render(
		p: RecordPrincipal,
		appRef: string,
		templateName: string,
		recordId: string,
		opts: { draft?: boolean } = {},
	): Promise<{ rendered: RenderedTemplate; defaultRecipient?: string }> {
		const draft = Boolean(opts.draft);
		const { app } = await this.loadApp(p, appRef, draft);
		const tmpl = (app.templates ?? []).find((t) => t.name === templateName);
		if (!tmpl) throw new ProblemError('notFound', `There is no template '${templateName}' on this app.`);

		const record = await this.records.get(p, tmpl.recordType, recordId, { app: appRef, draft, channel: 'ui' });
		const vars = templateVars(record);
		const liquidOpts = { timeZone: p.timeZone ?? 'UTC' };
		const subject = renderTemplate(tmpl.subject, vars, liquidOpts).trim() || tmpl.label;
		const text = renderTemplate(tmpl.body, vars, liquidOpts).trim();
		const accent = app.theme?.accent ?? app.theme?.primaryColor;

		const rendered: RenderedTemplate = {
			name: tmpl.name,
			kind: tmpl.kind,
			subject,
			text,
			...(tmpl.kind === 'email' ? { html: renderEmailHtml(subject, text, accent, app.name) } : {}),
			...(tmpl.kind === 'document' ? { html: renderDocumentHtml(subject, text, accent, app.name) } : {}),
			...(tmpl.kind === 'slack' ? { blocks: renderSlackBlocks(subject, text) } : {}),
		};
		const defaultRecipient =
			tmpl.toField && typeof record[tmpl.toField] === 'string' ? (record[tmpl.toField] as string).trim() : undefined;
		return { rendered, ...(defaultRecipient ? { defaultRecipient } : {}) };
	}

	/** Render an `email` template and deliver it via `MailPort` (SES in cloud, `/dev/outbox` locally). */
	async sendEmail(
		p: RecordPrincipal,
		appRef: string,
		templateName: string,
		recordId: string,
		opts: { to?: string; draft?: boolean } = {},
	): Promise<{ id: string; to: string; subject: string }> {
		if (!p.memberId) throw new ProblemError('forbidden', 'Only workspace members can send emails from templates.');
		const mail = this.host.mail;
		if (!mail) throw new ProblemError('unavailable', 'Email delivery is not configured on this server.');

		const { rendered, defaultRecipient } = await this.render(p, appRef, templateName, recordId, { draft: opts.draft });
		if (rendered.kind !== 'email') {
			throw new ProblemError('validation', `'${templateName}' is a ${rendered.kind} template, not an email template.`);
		}
		const to = (opts.to ?? defaultRecipient ?? '').trim();
		if (!EMAIL_RE.test(to)) {
			throw new ProblemError('validation', `Provide a valid recipient email address (got '${to || 'none'}').`);
		}
		const sent = await mail.send({
			to,
			subject: rendered.subject,
			text: rendered.text,
			html: rendered.html ?? rendered.text,
			tag: `template:${templateName}`,
			fromName: p.displayName ? `${p.displayName} via Sharable` : 'Sharable',
		});
		await this.db.writeAs(p).run((tx) =>
			audit(tx, p, {
				action: 'template.send',
				targetKind: 'record',
				targetId: recordId,
				detail: { template: templateName, to, messageId: sent.id },
			}),
		);
		return { id: sent.id, to, subject: rendered.subject };
	}
}
