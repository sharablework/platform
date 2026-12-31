import { describe, expect, it } from 'vitest';
import {
	ADMIN_SECTION_GROUPS,
	currentAdminSectionLabel,
	PLATFORM_OPS_SECTION_GROUPS,
	visibleAdminSectionGroups,
	WORKSPACE_ADMIN_SECTION_GROUPS,
} from './admin-sections.ts';

describe('Admin section layout and platform-operations gating', () => {
	it('keeps Security & governance workspace-scoped without Health & telemetry', () => {
		const security = ADMIN_SECTION_GROUPS.find((g) => g.title === 'Security & governance');
		expect(security).toBeDefined();
		expect(security?.platformAdminOnly).toBeFalsy();
		expect(security?.items.map((i) => i.slug)).toEqual(['secrets', 'data-rules', 'data-map', 'privacy']);
	});

	it('places Health & telemetry in a dedicated Platform operations group restricted to platform admins', () => {
		expect(PLATFORM_OPS_SECTION_GROUPS).toHaveLength(1);
		const ops = PLATFORM_OPS_SECTION_GROUPS[0];
		expect(ops.title).toBe('Platform operations');
		expect(ops.platformAdminOnly).toBe(true);
		expect(ops.items.map((i) => i.slug)).toEqual(['health']);
	});

	it('hides Platform operations for non-platform admins and exposes it for platform admins', () => {
		const regular = visibleAdminSectionGroups(false);
		expect(regular).toEqual(WORKSPACE_ADMIN_SECTION_GROUPS);
		expect(regular.flatMap((g) => g.items.map((i) => i.slug))).not.toContain('health');

		const platform = visibleAdminSectionGroups(true);
		expect(platform).toEqual(ADMIN_SECTION_GROUPS);
		expect(platform.flatMap((g) => g.items.map((i) => i.slug))).toContain('health');
	});

	it('resolves section labels including Health & telemetry and nested routes', () => {
		expect(currentAdminSectionLabel('/')).toBeNull();
		expect(currentAdminSectionLabel('/health')).toBe('Health & telemetry');
		expect(currentAdminSectionLabel('/tables')).toBe('Tables');
		expect(currentAdminSectionLabel('/t/deal')).toBe('Tables');
		expect(currentAdminSectionLabel('/data-flows/summary')).toBe('Data flows');
		expect(currentAdminSectionLabel('/communications/inbox')).toBe('Communications');
		expect(currentAdminSectionLabel('/admin-requests/req_1')).toBe('Connections');
		expect(currentAdminSectionLabel('/privacy')).toBe('Privacy requests');
	});
});
