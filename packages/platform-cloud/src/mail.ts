/**
 * Email on SES (§11.6.4): one verified sending address for the cell; the person a message comes from shows as the
 * sender's name ("Alex Rivera via Sharable") and in Reply-To, never as the address.
 */
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import type { MailPort } from '@sharablework/platform';

export interface SesMailConfig {
	region: string;
	/** The verified address mail is sent from, e.g. `no-reply@sharable.work`. */
	from: string;
	/** An SES configuration set, for bounce and complaint events. */
	configurationSet?: string;
	client?: SESv2Client;
}

/** A display name safe for a From header: no quotes, angle brackets or line breaks. */
export function displayName(name: string): string {
	return name
		.replace(/["<>\r\n\\]/g, '')
		.trim()
		.slice(0, 80);
}

export function createSesMail(config: SesMailConfig): MailPort {
	const ses = config.client ?? new SESv2Client({ region: config.region });
	return {
		async send(m) {
			const from = m.fromName ? `"${displayName(m.fromName)}" <${config.from}>` : config.from;
			const r = await ses.send(
				new SendEmailCommand({
					FromEmailAddress: from,
					Destination: { ToAddresses: [m.to] },
					...(m.replyTo ? { ReplyToAddresses: [m.replyTo] } : {}),
					Content: {
						Simple: {
							Subject: { Data: m.subject, Charset: 'UTF-8' },
							Body: { Text: { Data: m.text, Charset: 'UTF-8' }, Html: { Data: m.html, Charset: 'UTF-8' } },
						},
					},
					EmailTags: [{ Name: 'kind', Value: m.tag.replace(/[^a-zA-Z0-9_-]/g, '-') }],
					...(config.configurationSet ? { ConfigurationSetName: config.configurationSet } : {}),
				}),
			);
			return { id: r.MessageId ?? '' };
		},
	};
}
