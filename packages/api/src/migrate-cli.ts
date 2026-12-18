/** `pnpm migrate`: apply Sharable migrations, Better Auth's tables, then the job queue's. */
import { createKysely, createPool, databaseConfigFromEnv, migrate } from '@sharablework/database';
import { installJobs } from '@sharablework/platform-local';
import { migrateAuth } from './auth.ts';

const config = databaseConfigFromEnv();
const pool = createPool(config.ownerUrl, 2);
const db = createKysely(pool);
try {
	const applied = await migrate(db, config);
	console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is up to date.');
	await migrateAuth(pool, config.appRole);
	console.log('Auth tables are up to date.');
	console.log(`Job queue tables are up to date (schema ${await installJobs(config.ownerUrl, config.appRole)}).`);
} finally {
	await db.destroy();
}
