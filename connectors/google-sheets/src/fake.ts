/**
 * A fake Google (OAuth, Drive file list and change times, Sheets values) over in-memory spreadsheets, for tests and
 * local demos. `fakeGoogleSheets().fetch` stands in for the network.
 */

export interface FakeSheet {
	sheetId: number;
	title: string;
	/** Rows of cells as Sheets shows them (formatted text); the first row is the header. */
	rows: string[][];
}

export interface FakeSpreadsheet {
	id: string;
	name: string;
	modifiedTime: string;
	sheets: FakeSheet[];
}

export function fakeGoogleSheets() {
	const files: FakeSpreadsheet[] = [
		{
			id: 'sheetCustomers',
			name: 'Customers',
			modifiedTime: '2026-12-01T10:00:00.000Z',
			sheets: [
				{
					sheetId: 0,
					title: 'Customers',
					rows: [
						['Name', 'Email', 'Plan', 'Seats', 'Signed up'],
						['Ada Park', 'ada@acme.example', 'Pro', '12', '2026-03-01'],
						['Ben Ortiz', 'ben@bluebird.example', 'Free', '1', '2026-05-17'],
						['Chen Li', 'chen@cedar.example', 'Pro', '40', '2026-07-09'],
						['Dee Ng', 'dee@dune.example', 'Team', '5', '2026-09-30'],
					],
				},
				{
					sheetId: 77,
					title: 'Notes',
					rows: [
						['Topic', 'Text'],
						['Pricing', 'Raise Pro in spring'],
					],
				},
			],
		},
	];
	const touch = (f: FakeSpreadsheet) => {
		f.modifiedTime = new Date(Math.max(Date.now(), Date.parse(f.modifiedTime) + 1)).toISOString();
	};
	const json = (body: unknown, status = 200) =>
		new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
	const tabOf = (f: FakeSpreadsheet, range: string) => {
		const title = /^'((?:[^']|'')*)'/.exec(range)?.[1]?.replace(/''/g, "'") ?? range.split('!')[0];
		return f.sheets.find((s) => s.title === title);
	};
	const colIndex = (letters: string) => [...letters].reduce((n, c) => n * 26 + (c.charCodeAt(0) - 64), 0) - 1;
	const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
		const method = (init?.method ?? 'GET').toUpperCase();
		if (url.pathname.endsWith('/token')) {
			const form = new URLSearchParams(String(init?.body ?? ''));
			if (form.get('grant_type') === 'authorization_code' && form.get('code') !== 'good-code')
				return json({ error: 'invalid_grant', error_description: 'Bad Request' }, 400);
			return json({
				access_token: 'fake-google',
				expires_in: 3599,
				...(form.get('grant_type') === 'authorization_code' ? { refresh_token: 'fake-google-refresh' } : {}),
				token_type: 'Bearer',
			});
		}
		if (new Headers(init?.headers).get('authorization') !== 'Bearer fake-google')
			return json({ error: { code: 401, message: 'Request had invalid authentication credentials.' } }, 401);
		const path = url.pathname.replace(/^.*?(?=\/drive\/v3|\/v4\/spreadsheets)/, '');
		if (path === '/drive/v3/about')
			return json({ user: { displayName: 'Ada Park', emailAddress: 'ada@acme.example' } });
		if (path === '/drive/v3/files')
			return json({
				files: [...files]
					.sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime))
					.map((f) => ({ id: f.id, name: f.name })),
			});
		const file = /^\/drive\/v3\/files\/([^/]+)$/.exec(path);
		if (file) {
			const f = files.find((x) => x.id === file[1]);
			return f ? json({ modifiedTime: f.modifiedTime }) : json({ error: { message: 'File not found' } }, 404);
		}
		const m = /^\/v4\/spreadsheets\/([^/:]+)(?:\/values\/([^:]+)(:append)?|\/values:(batchUpdate))?$/.exec(path);
		const f = m ? files.find((x) => x.id === m[1]) : undefined;
		if (!m || !f) return json({ error: { message: 'Requested entity was not found.' } }, 404);
		if (!m[2] && !m[4])
			return json({
				properties: { title: f.name },
				sheets: f.sheets.map((s) => ({ properties: { sheetId: s.sheetId, title: s.title } })),
			});
		if (m[4] && method === 'POST') {
			const body = JSON.parse(String(init?.body)) as { data: { range: string; values: unknown[][] }[] };
			for (const d of body.data) {
				const tab = tabOf(f, d.range);
				const a1 = /!([A-Z]+)(\d+)$/.exec(d.range);
				if (!tab || !a1) return json({ error: { message: `Unable to parse range: ${d.range}` } }, 400);
				const row = Number(a1[2]) - 1;
				while (tab.rows.length <= row) tab.rows.push([]);
				const col = colIndex(a1[1]);
				while (tab.rows[row].length <= col) tab.rows[row].push('');
				tab.rows[row][col] = String(d.values[0][0] ?? '');
			}
			touch(f);
			return json({ totalUpdatedCells: body.data.length });
		}
		const range = decodeURIComponent(m[2] ?? '');
		const tab = tabOf(f, range);
		if (!tab) return json({ error: { message: `Unable to parse range: ${range}` } }, 400);
		if (m[3] && method === 'POST') {
			const body = JSON.parse(String(init?.body)) as { values: unknown[][] };
			for (const r of body.values)
				tab.rows.push(r.map((c) => (typeof c === 'boolean' ? (c ? 'TRUE' : 'FALSE') : String(c ?? ''))));
			touch(f);
			const n = tab.rows.length;
			return json({
				updates: { updatedRange: `'${tab.title}'!A${n}:${String.fromCharCode(64 + tab.rows[0].length)}${n}` },
			});
		}
		return json({ range, majorDimension: 'ROWS', values: tab.rows.map((r) => [...r]) });
	}) as typeof fetch;
	return {
		files,
		fetch: fetchImpl,
		credential: { accessToken: 'fake-google', refreshToken: 'fake-google-refresh' },
		/** Change a cell as a person would in Google Sheets. */
		edit(sheet: string, row: number, col: number, value: string) {
			const f = files.find((x) => x.id === sheet) as FakeSpreadsheet;
			f.sheets[0].rows[row][col] = value;
			touch(f);
		},
	};
}
