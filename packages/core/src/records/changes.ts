/** One saved change from a record's history (§9.3 after-hooks read it by id), inside the data plane (§11.3). */
import type { Tx } from '@sharablework/database';

export async function changeById(tx: Tx, workspaceId: string, environment: string, id: string) {
	return tx
		.selectFrom('record_history')
		.selectAll()
		.where('workspace_id', '=', workspaceId)
		.where('environment', '=', environment)
		.where('id', '=', id)
		.executeTakeFirst();
}
