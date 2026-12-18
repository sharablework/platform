/**
 * Customer site domains on CloudFront (§15.2): one distribution tenant per domain, on the cell's multi-tenant sites
 * distribution and connection group, each with a CloudFront-managed certificate that CloudFront validates once the
 * customer's CNAME points at the connection group's routing endpoint.
 */
import {
	CloudFrontClient,
	CreateDistributionTenantCommand,
	DeleteDistributionTenantCommand,
	GetDistributionTenantCommand,
	GetManagedCertificateDetailsCommand,
	UpdateDistributionTenantCommand,
} from '@aws-sdk/client-cloudfront';
import type { DomainsPort } from '@sharablework/platform';

export interface CloudFrontDomainsConfig {
	distributionId: string;
	connectionGroupId: string;
	/** The connection group's routing endpoint: where customers point their CNAME. */
	cnameTarget: string;
	client?: CloudFrontClient;
}

const FAILED = new Set(['validation-timed-out', 'revoked', 'failed', 'expired']);

export function createCloudFrontDomains(config: CloudFrontDomainsConfig): DomainsPort {
	// CloudFront is global; its API lives in us-east-1.
	const cf = config.client ?? new CloudFrontClient({ region: 'us-east-1' });
	return {
		async attach(domain) {
			const r = await cf.send(
				new CreateDistributionTenantCommand({
					DistributionId: config.distributionId,
					ConnectionGroupId: config.connectionGroupId,
					// Tenant names: letters, digits, dots and hyphens.
					Name: domain.replace(/[^a-zA-Z0-9.-]/g, '-').slice(0, 128),
					Domains: [{ Domain: domain }],
					Enabled: true,
					ManagedCertificateRequest: { ValidationTokenHost: 'cloudfront', PrimaryDomainName: domain },
				}),
			);
			const ref = r.DistributionTenant?.Id;
			if (!ref) throw new Error('CloudFront made no tenant.');
			return { ref, target: config.cnameTarget };
		},
		async status(ref) {
			const t = await cf.send(new GetDistributionTenantCommand({ Identifier: ref }));
			const cert = await cf
				.send(new GetManagedCertificateDetailsCommand({ Identifier: ref }))
				.then((c) => c.ManagedCertificateDetails?.CertificateStatus)
				.catch(() => undefined);
			if (cert && FAILED.has(cert))
				return {
					state: 'failed',
					detail: `The certificate ${cert.replace(/-/g, ' ')}: point the CNAME at the address shown, then add the domain again.`,
				};
			const domainActive = (t.DistributionTenant?.Domains ?? []).every((d) => d.Status === 'active');
			if (cert === 'issued' && domainActive) return { state: 'active' };
			return {
				state: 'pending',
				detail:
					cert === 'issued'
						? 'The certificate is ready; the edge is finishing.'
						: 'Waiting for the CNAME and the certificate.',
			};
		},
		async detach(ref) {
			const t = await cf.send(new GetDistributionTenantCommand({ Identifier: ref })).catch(() => undefined);
			if (!t?.DistributionTenant) return;
			let etag = t.ETag;
			// A tenant is deleted once disabled.
			if (t.DistributionTenant.Enabled) {
				const u = await cf.send(
					new UpdateDistributionTenantCommand({
						Id: ref,
						IfMatch: etag,
						Enabled: false,
						DistributionId: t.DistributionTenant.DistributionId,
						Domains: (t.DistributionTenant.Domains ?? []).map((d) => ({ Domain: d.Domain })),
					}),
				);
				etag = u.ETag;
			}
			await cf.send(new DeleteDistributionTenantCommand({ Id: ref, IfMatch: etag })).catch((e) => {
				// Still deploying the change: it stays disabled, serving nothing, and can be removed later.
				console.error('Removing a site domain tenant', e);
			});
		},
	};
}
