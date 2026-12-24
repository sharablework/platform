/**
 * Stable ids: a prefix, then a time-sortable lower-case base32 string (10 chars of milliseconds,
 * 12 random chars). Ids are never reused (§5.1).
 */
const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

export type IdPrefix =
	| 'ws' // workspace
	| 'mem' // member
	| 'grp' // workspace group / team (Phase 12a)
	| 'whk' // webhook
	| 'dsr' // data subject request
	| 'hld' // legal hold
	| 'trl' // record trail (§12.9)
	| 'acc' // access list entry (§11.6)
	| 'rgr' // record grant (§11.6.3)
	| 'cmt' // record comment (Phase 11a)
	| 'apr' // record approval (Phase 10c)
	| 'fil' // record file attachment
	| 'ntf' // notification (§11.6.7)
	| 'inv' // invitation (§11.6)
	| 'req' // access request (§11.6)
	| 'app'
	| 'tbl' // table
	| 'fld' // field
	| 'rt' // record type
	| 'vw' // view
	| 'qry' // query
	| 'pg' // page
	| 'fn' // function
	| 'pl' // pipeline
	| 'cmp' // component
	| 'cnr' // custom connector
	| 'rec' // record
	| 'chg' // change log / history entry
	| 'chr' // change request
	| 'prp' // proposal
	| 'aud' // audit entry
	| 'evt' // usage event
	| 'run'
	| 'con' // connection
	| 'adm' // admin setup request
	| 'fb' // session feedback submission
	| 'def'; // generic definition

export function newId(prefix: IdPrefix, now: number = Date.now()): string {
	let time = '';
	let t = now;
	for (let i = 0; i < 10; i++) {
		time = ALPHABET[t % 32] + time;
		t = Math.floor(t / 32);
	}
	const bytes = new Uint8Array(12);
	globalThis.crypto.getRandomValues(bytes);
	let rand = '';
	for (const b of bytes) rand += ALPHABET[b % 32];
	return `${prefix}_${time}${rand}`;
}

export function idPrefix(id: string): string {
	return id.slice(0, id.indexOf('_'));
}
