/**
 * The emails sharing sends (§11.6.4), in the product's words. Plain text and simple HTML that every client shows the
 * same: one message, one button. Everything a person typed (names, notes, titles) is escaped.
 */
import type { MailMessage } from '@sharablework/platform';

const esc = (s: string) =>
	s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Accent names (§7.10) as the colours email clients show: the 600 step of each palette. */
const ACCENT_HEX: Record<string, string> = {
	sharable: '#a8329b',
	indigo: '#6366b6',
	blue: '#3273b2',
	sky: '#007d98',
	cyan: '#007f8a',
	teal: '#038370',
	green: '#008652',
	lime: '#6a7900',
	amber: '#936700',
	orange: '#b05100',
	red: '#c32a5e',
	rose: '#b34169',
	pink: '#a74883',
	purple: '#944ab3',
	violet: '#7d5ab3',
	slate: '#60718a',
};

/** The workspace's brand on an email (§7.10): its accent on the button, its name beside Sharable's. */
export interface MailBrand {
	accent?: string;
	workspace?: string;
}

/** A colour for the button from a brand accent: a palette name or `#rrggbb`; the Sharable violet otherwise. */
export function buttonColour(accent: string | undefined): string {
	if (accent && /^#[0-9a-f]{6}$/i.test(accent)) return accent;
	return (accent && ACCENT_HEX[accent]) || ACCENT_HEX.sharable;
}

/** One line, no line breaks: for subjects and headings. */
const line = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();

function layout(o: {
	heading: string;
	paragraphs: string[];
	note?: string;
	button: { label: string; url: string };
	brand?: MailBrand;
}) {
	const colour = buttonColour(o.brand?.accent);
	const by = o.brand?.workspace ? `Sent by Sharable for ${esc(line(o.brand.workspace))}.` : 'Sent by Sharable.';
	const note = o.note
		? `<blockquote style="margin:16px 0;padding:8px 14px;border-left:3px solid #dbc9e2;color:#684f73;white-space:pre-wrap">${esc(o.note)}</blockquote>`
		: '';
	const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#fffbf8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#280f32">
<div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #ecdff0;border-radius:16px;padding:28px">
<h1 style="font-size:18px;margin:0 0 12px">${esc(o.heading)}</h1>
${note}
${o.paragraphs.map((p) => `<p style="font-size:14px;line-height:1.5;margin:0 0 12px;color:#684f73">${esc(p)}</p>`).join('\n')}
<p style="margin:20px 0"><a href="${esc(o.button.url)}" style="display:inline-block;background:${colour};color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:999px;font-size:14px;font-weight:600">${esc(o.button.label)}</a></p>
<p style="font-size:12px;color:#8f7799;margin:16px 0 0">${by}</p>
</div></body></html>`;
	const text = [
		o.heading,
		'',
		...(o.note ? [o.note, ''] : []),
		...o.paragraphs,
		'',
		`${o.button.label}: ${o.button.url}`,
	]
		.join('\n')
		.trim();
	return { html, text };
}

export function inviteMail(o: {
	brand?: MailBrand;
	to: string;
	from: { name: string; email?: string };
	what: string;
	workspace: string;
	note?: string;
	url: string;
	/** They already have access: the message says so instead of inviting. */
	alreadyIn?: boolean;
	days: number;
}): MailMessage {
	const subject = line(`${o.from.name} shared “${o.what}” with you`);
	const body = layout({
		brand: o.brand,
		heading: subject,
		note: o.note,
		paragraphs: o.alreadyIn
			? [`It's in ${o.workspace} on Sharable.`]
			: [
					`It's in ${o.workspace} on Sharable. The button opens it and signs you in as ${o.to}: no password needed.`,
					`The link works once, for ${o.days} days.`,
				],
		button: { label: `Open ${line(o.what)}`, url: o.url },
	});
	return {
		to: o.to,
		subject,
		...body,
		tag: 'invite',
		fromName: `${o.from.name} via Sharable`,
		...(o.from.email ? { replyTo: o.from.email } : {}),
	};
}

export function memberInviteMail(o: {
	brand?: MailBrand;
	to: string;
	from: { name: string; email?: string };
	workspace: string;
	url: string;
	days: number;
}): MailMessage {
	const subject = line(`${o.from.name} added you to ${o.workspace} on Sharable`);
	return {
		to: o.to,
		subject,
		...layout({
			brand: o.brand,
			heading: subject,
			paragraphs: [`The button signs you in as ${o.to}: no password needed. The link works once, for ${o.days} days.`],
			button: { label: `Open ${line(o.workspace)}`, url: o.url },
		}),
		tag: 'member-invite',
		fromName: `${o.from.name} via Sharable`,
		...(o.from.email ? { replyTo: o.from.email } : {}),
	};
}

export function builderInviteMail(o: {
	brand?: MailBrand;
	to: string;
	from: { name: string; email?: string };
	app: string;
	workspace: string;
	note?: string;
	url: string;
	alreadyIn?: boolean;
	days: number;
}): MailMessage {
	const subject = line(`${o.from.name} invited you to build “${o.app}”`);
	return {
		to: o.to,
		subject,
		...layout({
			brand: o.brand,
			heading: subject,
			note: o.note,
			paragraphs: o.alreadyIn
				? [`You can now edit and publish ${o.app} in ${o.workspace} on Sharable.`]
				: [
						`You're invited to build and publish ${o.app} in ${o.workspace} on Sharable. The button signs you in as ${o.to}: no password needed.`,
						`The link works once, for ${o.days} days.`,
					],
			button: { label: `Build ${line(o.app)}`, url: o.url },
		}),
		tag: 'builder-invite',
		fromName: `${o.from.name} via Sharable`,
		...(o.from.email ? { replyTo: o.from.email } : {}),
	};
}

/** A reminder for an invitation nobody has used yet (§11.6.4): once, a few days in, with a fresh link. */
export function inviteReminderMail(o: {
	brand?: MailBrand;
	to: string;
	from: string;
	what: string;
	workspace: string;
	url: string;
	days: number;
}): MailMessage {
	const subject = line(`Reminder: ${o.from} shared “${o.what}” with you`);
	return {
		to: o.to,
		subject,
		...layout({
			brand: o.brand,
			heading: subject,
			paragraphs: [
				`It's in ${o.workspace} on Sharable. The button opens it and signs you in as ${o.to}: no password needed.`,
				`The link works once, for ${o.days} days. If you'd rather not, ignore this: there won't be another reminder.`,
			],
			button: { label: `Open ${line(o.what)}`, url: o.url },
		}),
		tag: 'invite-reminder',
		fromName: `${line(o.from)} via Sharable`,
	};
}

export function accessRequestMail(o: {
	to: string;
	requester: { name: string; email: string };
	app: string;
	note?: string;
	/** Who passed the link on, when they can't answer themselves. */
	via?: string;
	/** When someone who already has access asks for a higher level (e.g. "Can edit" or a role label). */
	requestedLevelLabel?: string;
	url: string;
}): MailMessage {
	const subject = o.requestedLevelLabel
		? line(`${o.requester.name} asks for ${o.requestedLevelLabel} access to ${o.app}`)
		: line(`${o.requester.name} asks to open ${o.app}`);
	const lead = o.requestedLevelLabel
		? `${o.requester.name} (${o.requester.email}) asked for ${line(o.requestedLevelLabel)} access to ${o.app}.`
		: `${o.requester.name} (${o.requester.email}) followed a link to ${o.app}${o.via ? ` that ${line(o.via)} passed on` : ''} and can't open it yet.`;
	return {
		to: o.to,
		subject,
		...layout({
			heading: subject,
			note: o.note,
			paragraphs: [lead, 'The button shows what they asked for, with Approve and Decline. You sign in to answer.'],
			button: { label: 'Approve or decline', url: o.url },
		}),
		tag: 'access-request',
		replyTo: o.requester.email,
	};
}

export function accessGrantedMail(o: {
	to: string;
	app: string;
	by: string;
	levelLabel?: string;
	url: string;
	brand?: MailBrand;
}): MailMessage {
	const subject = o.levelLabel
		? line(`You have ${o.levelLabel} access to ${o.app} now`)
		: line(`You can open ${o.app} now`);
	return {
		to: o.to,
		subject,
		...layout({
			brand: o.brand,
			heading: subject,
			paragraphs: [`${o.by} said yes to your request.`],
			button: { label: `Open ${line(o.app)}`, url: o.url },
		}),
		tag: 'access-granted',
	};
}

export function signInLinkMail(o: { to: string; url: string; minutes: number }): MailMessage {
	return {
		to: o.to,
		subject: 'Your Sharable sign-in link',
		...layout({
			heading: 'Sign in to Sharable',
			paragraphs: [
				`This link signs you in as ${o.to}. It works once, for ${o.minutes} minutes.`,
				"If you didn't ask for it, ignore this email.",
			],
			button: { label: 'Sign in', url: o.url },
		}),
		tag: 'sign-in-link',
	};
}

export function signInCodeMail(o: { to: string; code: string; minutes: number }): MailMessage {
	const text = `Your Sharable sign-in code is ${o.code}\n\nIt works for ${o.minutes} minutes. If you didn't ask for it, ignore this email.`;
	return {
		to: o.to,
		subject: `${o.code} is your Sharable sign-in code`,
		text,
		html: `<!doctype html><html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:24px;color:#18181b"><p style="font-size:14px">Your Sharable sign-in code is</p><p style="font-size:28px;font-weight:700;letter-spacing:6px">${esc(o.code)}</p><p style="font-size:13px;color:#71717a">It works for ${o.minutes} minutes. If you didn't ask for it, ignore this email.</p></body></html>`,
		tag: 'sign-in-code',
	};
}

export interface SignupAttribution {
	firstChannel?: string;
	firstDetail?: string;
	firstLanding?: string;
	firstRef?: string;
	lastChannel?: string;
	lastDetail?: string;
	lastLanding?: string;
	lastRef?: string;
	utmSource?: string;
	utmMedium?: string;
	utmCampaign?: string;
	utmTerm?: string;
	utmContent?: string;
	ref?: string;
	trail?: string[];
}

export interface NewUserSignupMailOptions {
	to: string;
	user: { id: string; email: string; name: string };
	workspace?: { name: string; slug: string };
	method?: string;
	idea?: string;
	plan?: string;
	invitedTo?: { workspace: string; app?: string; from?: string };
	attribution?: SignupAttribution;
	referer?: string;
	signedUpAt: Date;
	appUrl?: string;
}

const SIGNUP_METHOD_LABELS: Record<string, string> = {
	password: 'Email & password',
	magic_link: 'Email magic link',
	email_otp: '6-digit email code',
	invite: 'Invitation link',
	sso: 'Company SSO',
};

function formatTouch(channel?: string, detail?: string): string | undefined {
	const c = channel?.trim();
	const d = detail?.trim();
	if (!c && !d) return undefined;
	if (c && d && d !== c) return `${c} (${d})`;
	return c || d;
}

/** Operator notification when a new user signs up (opt-in via SHARABLE_SIGNUP_NOTIFY_EMAILS; off by default). */
export function newUserSignupMail(o: NewUserSignupMailOptions): MailMessage {
	const displayName = line(o.user.name);
	const email = line(o.user.email);
	const who = displayName && displayName.toLowerCase() !== email.toLowerCase() ? `${displayName} (${email})` : email;
	const subject = line(`New Sharable signup: ${who}`);

	const rows: Array<[string, string]> = [
		['Email', email],
		['Name', displayName || '(not provided)'],
	];
	if (o.workspace) {
		rows.push(['Workspace', `${line(o.workspace.name)} (${line(o.workspace.slug)})`]);
	}
	if (o.method) {
		rows.push(['Method', SIGNUP_METHOD_LABELS[o.method] ?? line(o.method)]);
	}
	if (o.invitedTo) {
		const target = o.invitedTo.app
			? `“${line(o.invitedTo.app)}” in ${line(o.invitedTo.workspace)}`
			: line(o.invitedTo.workspace);
		const by = o.invitedTo.from ? ` (invited by ${line(o.invitedTo.from)})` : '';
		rows.push(['Invited to', `${target}${by}`]);
	}
	if (o.plan?.trim()) {
		rows.push(['Selected plan', line(o.plan)]);
	}
	rows.push(['User ID', line(o.user.id)]);
	rows.push(['Signed up', o.signedUpAt.toISOString()]);

	const attr = o.attribution;
	const attrRows: Array<[string, string]> = [];
	const firstTouch = formatTouch(attr?.firstChannel, attr?.firstDetail);
	const lastTouch = formatTouch(attr?.lastChannel, attr?.lastDetail);
	if (firstTouch) attrRows.push(['First touch', firstTouch]);
	if (lastTouch && lastTouch !== firstTouch) attrRows.push(['Last touch', lastTouch]);
	if (attr?.firstLanding?.trim()) attrRows.push(['First landing', line(attr.firstLanding)]);
	if (attr?.lastLanding?.trim() && attr.lastLanding.trim() !== attr.firstLanding?.trim()) {
		attrRows.push(['Last landing', line(attr.lastLanding)]);
	}
	const referrer = attr?.firstRef?.trim() || attr?.lastRef?.trim() || o.referer?.trim();
	if (referrer) attrRows.push(['Referrer', line(referrer)]);

	const utms: string[] = [];
	if (attr?.utmSource?.trim()) utms.push(`source=${line(attr.utmSource)}`);
	if (attr?.utmMedium?.trim()) utms.push(`medium=${line(attr.utmMedium)}`);
	if (attr?.utmCampaign?.trim()) utms.push(`campaign=${line(attr.utmCampaign)}`);
	if (attr?.utmTerm?.trim()) utms.push(`term=${line(attr.utmTerm)}`);
	if (attr?.utmContent?.trim()) utms.push(`content=${line(attr.utmContent)}`);
	if (attr?.ref?.trim()) utms.push(`ref=${line(attr.ref)}`);
	if (utms.length > 0) attrRows.push(['UTM / Ref', utms.join(', ')]);
	if (attr?.trail && attr.trail.length > 0) {
		attrRows.push(['Journey', attr.trail.map((t) => line(t)).join(' > ')]);
	}

	const idea = o.idea?.trim();
	const renderTable = (items: Array<[string, string]>) =>
		`<table style="width:100%;border-collapse:collapse;margin:12px 0">${items
			.map(
				([k, v]) =>
					`<tr><td style="padding:6px 12px 6px 0;font-size:13px;color:#8f7799;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:6px 0;font-size:13px;color:#280f32;word-break:break-word">${esc(v)}</td></tr>`,
			)
			.join('')}</table>`;

	const ideaHtml = idea
		? `<div style="margin:16px 0;padding:12px 14px;background:#faf5fc;border-left:3px solid #a8329b;border-radius:0 8px 8px 0"><div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;color:#8f7799;margin-bottom:4px">Landing-page idea</div><div style="font-size:14px;line-height:1.5;color:#280f32;white-space:pre-wrap">${esc(idea)}</div></div>`
		: '';
	const attrHtml =
		attrRows.length > 0
			? `<h2 style="font-size:13px;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;color:#8f7799;margin:20px 0 4px">Referral &amp; attribution</h2>${renderTable(attrRows)}`
			: '';
	const footer = o.appUrl
		? `Sent by Sharable (${esc(line(o.appUrl))}). Reply to email ${esc(email)} directly.`
		: `Sent by Sharable. Reply to email ${esc(email)} directly.`;

	const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#fffbf8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#280f32">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #ecdff0;border-radius:16px;padding:28px">
<h1 style="font-size:18px;margin:0 0 12px">${esc(subject)}</h1>
${ideaHtml}
${renderTable(rows)}
${attrHtml}
<p style="font-size:12px;color:#8f7799;margin:20px 0 0">${footer}</p>
</div></body></html>`;

	const textLines = [
		subject,
		'',
		...(idea ? ['Landing-page idea:', idea, ''] : []),
		...rows.map(([k, v]) => `${k}: ${v}`),
		...(attrRows.length > 0 ? ['', 'Referral & attribution:', ...attrRows.map(([k, v]) => `${k}: ${v}`)] : []),
	];

	return {
		to: o.to,
		subject,
		html,
		text: textLines.join('\n').trim(),
		tag: 'signup-notify',
		replyTo: email,
	};
}
