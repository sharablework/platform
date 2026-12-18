// biome-ignore-all lint/suspicious/noExplicitAny: a stand-in client records loosely typed inputs
import type { CloudFrontClient } from '@aws-sdk/client-cloudfront';
import { describe, expect, it } from 'vitest';
import { createCloudFrontDomains } from './domains.ts';

/** A CloudFront client that records commands and answers from a script. */
function client(answers: Record<string, (input: any) => unknown>) {
	const sent: { name: string; input: any }[] = [];
	const c = {
		send: async (cmd: { constructor: { name: string }; input: unknown }) => {
			const name = cmd.constructor.name;
			sent.push({ name, input: cmd.input });
			const a = answers[name];
			if (!a) throw new Error(`unexpected ${name}`);
			return a(cmd.input);
		},
	};
	return { sent, client: c as unknown as CloudFrontClient };
}

const config = { distributionId: 'EDIST', connectionGroupId: 'cg_1', cnameTarget: 'd111.cloudfront.net' };

describe('CloudFront site domains', () => {
	it('adds a tenant with a CloudFront-managed certificate, on the connection group', async () => {
		const c = client({ CreateDistributionTenantCommand: () => ({ DistributionTenant: { Id: 'dt_1' } }) });
		const d = createCloudFrontDomains({ ...config, client: c.client });
		expect(await d.attach('book.example.org')).toEqual({ ref: 'dt_1', target: 'd111.cloudfront.net' });
		expect(c.sent[0]?.input).toMatchObject({
			DistributionId: 'EDIST',
			ConnectionGroupId: 'cg_1',
			Domains: [{ Domain: 'book.example.org' }],
			Enabled: true,
			ManagedCertificateRequest: { ValidationTokenHost: 'cloudfront', PrimaryDomainName: 'book.example.org' },
		});
	});

	it('is active once the certificate is issued and the domain is live, and says when it failed', async () => {
		const tenant = (status: string) => () => ({
			DistributionTenant: { Domains: [{ Domain: 'a.example.org', Status: status }] },
		});
		const cert = (s: string) => () => ({ ManagedCertificateDetails: { CertificateStatus: s } });
		const at = (t: string, s: string) =>
			createCloudFrontDomains({
				...config,
				client: client({ GetDistributionTenantCommand: tenant(t), GetManagedCertificateDetailsCommand: cert(s) })
					.client,
			}).status('dt_1');
		expect((await at('active', 'issued')).state).toBe('active');
		expect((await at('inactive', 'pending-validation')).state).toBe('pending');
		expect((await at('inactive', 'validation-timed-out')).state).toBe('failed');
	});

	it('disables a tenant before deleting it', async () => {
		const c = client({
			GetDistributionTenantCommand: () => ({
				ETag: 'e1',
				DistributionTenant: { Enabled: true, DistributionId: 'EDIST', Domains: [{ Domain: 'a.example.org' }] },
			}),
			UpdateDistributionTenantCommand: () => ({ ETag: 'e2' }),
			DeleteDistributionTenantCommand: () => ({}),
		});
		await createCloudFrontDomains({ ...config, client: c.client }).detach('dt_1');
		expect(c.sent.map((s) => s.name)).toEqual([
			'GetDistributionTenantCommand',
			'UpdateDistributionTenantCommand',
			'DeleteDistributionTenantCommand',
		]);
		expect(c.sent[1]?.input).toMatchObject({ Id: 'dt_1', IfMatch: 'e1', Enabled: false });
		expect(c.sent[2]?.input).toEqual({ Id: 'dt_1', IfMatch: 'e2' });
	});
});
