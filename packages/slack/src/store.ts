/**
 * Pluggable persistence port for the Slack extension.
 * Keeps all Slack installation & user-link state isolated from Sharable's core tables.
 */
import type { SlackChannelPin, SlackInstallation, SlackUserLink } from './types.ts';

export interface SlackStore {
	// Installations (1 Slack workspace/org can serve any number of Sharable workspaces)
	saveInstallation(inst: SlackInstallation): Promise<void>;
	getInstallation(lookup: { teamId?: string; enterpriseId?: string }): Promise<SlackInstallation | undefined>;
	deleteInstallation(lookup: { teamId?: string; enterpriseId?: string }): Promise<void>;

	// Per-user Slack <-> Sharable account links
	saveUserLink(link: SlackUserLink): Promise<void>;
	getUserLink(slackTeamId: string, slackUserId: string): Promise<SlackUserLink | undefined>;
	deleteUserLink(slackTeamId: string, slackUserId: string): Promise<void>;
	deleteUserLinksForTeam(slackTeamId: string): Promise<void>;
	listUserLinks(slackTeamId: string): Promise<SlackUserLink[]>;

	// Single-use nonces for OAuth / Standardized Auth flows
	putNonce(nonce: string, data: Record<string, unknown>, ttlSeconds: number): Promise<void>;
	consumeNonce(nonce: string): Promise<Record<string, unknown> | undefined>;

	// Channel pins (dashboards / apps pinned to Slack channels)
	savePin(pin: SlackChannelPin): Promise<void>;
	listPins(slackTeamId: string, channelId: string): Promise<SlackChannelPin[]>;
}

/** In-memory store for tests and zero-setup local development. */
export class MemorySlackStore implements SlackStore {
	private installations = new Map<string, SlackInstallation>();
	private userLinks = new Map<string, SlackUserLink>();
	private nonces = new Map<string, { data: Record<string, unknown>; exp: number }>();
	private pins = new Map<string, SlackChannelPin[]>();

	private instKey(lookup: { teamId?: string; enterpriseId?: string }): string {
		if (lookup.teamId) return `team:${lookup.teamId}`;
		if (lookup.enterpriseId) return `ent:${lookup.enterpriseId}`;
		return '';
	}

	async saveInstallation(inst: SlackInstallation): Promise<void> {
		if (inst.teamId) this.installations.set(`team:${inst.teamId}`, inst);
		if (inst.enterpriseId && inst.isEnterpriseInstall) this.installations.set(`ent:${inst.enterpriseId}`, inst);
	}

	async getInstallation(lookup: { teamId?: string; enterpriseId?: string }): Promise<SlackInstallation | undefined> {
		if (lookup.teamId) {
			const hit = this.installations.get(`team:${lookup.teamId}`);
			if (hit) return hit;
		}
		if (lookup.enterpriseId) {
			const hit = this.installations.get(`ent:${lookup.enterpriseId}`);
			if (hit) return hit;
		}
		return this.installations.get(this.instKey(lookup));
	}

	async deleteInstallation(lookup: { teamId?: string; enterpriseId?: string }): Promise<void> {
		if (lookup.teamId) this.installations.delete(`team:${lookup.teamId}`);
		if (lookup.enterpriseId) this.installations.delete(`ent:${lookup.enterpriseId}`);
	}

	async saveUserLink(link: SlackUserLink): Promise<void> {
		this.userLinks.set(`${link.slackTeamId}:${link.slackUserId}`, link);
	}

	async getUserLink(slackTeamId: string, slackUserId: string): Promise<SlackUserLink | undefined> {
		return this.userLinks.get(`${slackTeamId}:${slackUserId}`);
	}

	async deleteUserLink(slackTeamId: string, slackUserId: string): Promise<void> {
		this.userLinks.delete(`${slackTeamId}:${slackUserId}`);
	}

	async deleteUserLinksForTeam(slackTeamId: string): Promise<void> {
		for (const [key, link] of this.userLinks) {
			if (link.slackTeamId === slackTeamId) this.userLinks.delete(key);
		}
	}

	async listUserLinks(slackTeamId: string): Promise<SlackUserLink[]> {
		return [...this.userLinks.values()].filter((l) => l.slackTeamId === slackTeamId);
	}

	async putNonce(nonce: string, data: Record<string, unknown>, ttlSeconds: number): Promise<void> {
		this.nonces.set(nonce, { data, exp: Date.now() + ttlSeconds * 1000 });
	}

	async consumeNonce(nonce: string): Promise<Record<string, unknown> | undefined> {
		const entry = this.nonces.get(nonce);
		this.nonces.delete(nonce);
		if (!entry || entry.exp <= Date.now()) return undefined;
		return entry.data;
	}

	async savePin(pin: SlackChannelPin): Promise<void> {
		const k = `${pin.slackTeamId}:${pin.channelId}`;
		const list = (this.pins.get(k) ?? []).filter((p) => p.url !== pin.url);
		list.push(pin);
		this.pins.set(k, list);
	}

	async listPins(slackTeamId: string, channelId: string): Promise<SlackChannelPin[]> {
		return [...(this.pins.get(`${slackTeamId}:${channelId}`) ?? [])];
	}
}
