/**
 * `pnpm seed`: create a demo user (demo@sharable.work / sharable-demo) with a CRM app and sample data.
 * Safe to run again: an existing demo user is reused, and an existing CRM app is left alone.
 */

import { seedCrm } from './seed.ts';
import { createServer } from './server.ts';

const email = process.env.SEED_EMAIL ?? 'demo@sharable.work';
const password = process.env.SEED_PASSWORD ?? 'sharable-demo';
const server = createServer();
try {
	let user = await server.core.workspaces.userByEmail(email);
	if (!user) {
		await server.auth.api.signUpEmail({ body: { email, password, name: 'Demo Maker' } });
		user = await server.core.workspaces.userByEmail(email);
	}
	if (!user) throw new Error('Could not create the demo user');
	const [ws] = await server.core.workspaces.listForUser(user.id);
	const p = await server.core.workspaces.principalFor(user.id, ws.id);
	const apps = await server.core.apps.list(p);
	if (apps.some((a) => a.slug === 'crm')) {
		console.log(`The CRM app already exists in ${ws.slug}.`);
	} else {
		const r = await seedCrm(server.core, p);
		console.log(
			`Seeded the CRM app in workspace '${ws.slug}': ${r.companies.length} companies, ${r.deals.length} deals.`,
		);
	}
	console.log(`Sign in as ${email} / ${password}`);
} finally {
	await server.close();
}
