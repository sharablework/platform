/**
 * The address holds the state (§11.6.5). The helpers round-trip, and a guard keeps the rule: every piece of component
 * state in the runtime is listed below with why it may stay out of the address. State that changes what a screen
 * shows (which records, in what order, which day, which record is open) goes in the address instead.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { clearScope, formatDay, formatSort, linkToScreen, parseDay, parseSort, sameSort } from './address.ts';

describe('address helpers', () => {
	it('round-trips a sort', () => {
		const sort = [
			{ field: 'stage', direction: 'asc' as const },
			{ field: 'amount', direction: 'desc' as const },
		];
		expect(formatSort(sort)).toBe('stage,amount:desc');
		expect(parseSort(formatSort(sort))).toEqual(sort);
		expect(sameSort(sort, parseSort('stage,amount:desc'))).toBe(true);
		expect(formatSort([])).toBeUndefined();
	});

	it('drops sort fields the data type no longer has', () => {
		expect(parseSort('gone,amount:desc', [{ name: 'amount' }])).toEqual([{ field: 'amount', direction: 'desc' }]);
		expect(parseSort('gone', [{ name: 'amount' }])).toBeUndefined();
	});

	it('round-trips a calendar day and refuses nonsense', () => {
		const d = parseDay('2026-12-14');
		expect(d && formatDay(d)).toBe('2026-12-14');
		expect(parseDay('14/12/2026')).toBeUndefined();
		expect(parseDay(undefined)).toBeUndefined();
	});

	it('clears one scope and nothing else', () => {
		const p = new URLSearchParams('q=a&peek.s1.q=b&peek.s2.sort=x&b0-0.q=c&open=deal:1');
		clearScope(p, 'peek');
		expect(p.toString()).toBe('q=a&b0-0.q=c&open=deal%3A1');
	});

	it('links to the published app from the preview, without design mode', () => {
		const where = {
			origin: 'https://app.sharable.work',
			pathname: '/w/acme/p/crm/v/deals',
			search: '?edit=1&sort=amount:desc&open=deal:7',
		};
		expect(linkToScreen(where, '/w/acme/p/crm', '/w/acme/a/crm')).toBe(
			'https://app.sharable.work/w/acme/a/crm/v/deals?sort=amount%3Adesc&open=deal%3A7',
		);
		expect(linkToScreen({ ...where, pathname: '/w/acme/a/crm/r/deal/7', search: '' }, '/w/acme/a/crm')).toBe(
			'https://app.sharable.work/w/acme/a/crm/r/deal/7',
		);
	});

	it('says who copied the link, in place of whoever passed it on before', () => {
		const where = { origin: 'https://x', pathname: '/w/acme/a/crm/v/deals', search: '?from=mem_old&q=acme' };
		expect(linkToScreen(where, '/w/acme/a/crm', undefined, 'mem_me')).toBe(
			'https://x/w/acme/a/crm/v/deals?q=acme&from=mem_me',
		);
		expect(linkToScreen(where, '/w/acme/a/crm')).toBe('https://x/w/acme/a/crm/v/deals?q=acme');
	});
});

/**
 * Component state allowed to stay out of the address, as `file:name` and why. Anything not listed fails the guard:
 * put it in the address (see `useAddress`), or add it here if it is only one person's screen or a moment in time.
 */
const LOCAL_STATE: Record<string, string> = {
	'ComponentFrame.tsx:height': 'measured size of a custom component',
	'page/Chart.tsx:hot': 'the bar under the pointer',
	'page/BlocksExtra.tsx:asking': 'an action’s input modal or screen flow open from an actions/callout block',
	'page/BlocksExtra.tsx:busy': 'a page action running',
	'record/Detail.tsx:open': 'a folded section is one person’s screen',
	'record/Detail.tsx:editing': 'a field being edited',
	'record/Detail.tsx:error': 'a save error on a field',
	'record/Detail.tsx:saved': 'the saved tick after an edit',
	'record/Detail.tsx:all': 'history expanded: one person’s screen',
	'record/Detail.tsx:draftBody': 'in-progress comment text before posting',
	'shell/AppRuntimeView.tsx:v': 'sidebar collapsed, kept per browser',
	'shell/AppRuntimeView.tsx:w': 'menu width, kept per browser',
	'shell/AppRuntimeView.tsx:resizing': 'the menu edge being dragged',
	'shell/AppRuntimeView.tsx:mobileNav': 'phone menu open',
	'shell/AppRuntimeView.tsx:searching': 'the command menu open',
	'shell/AppRuntimeView.tsx:shortcuts': 'the shortcuts sheet open',
	'shell/ShellOverlays.tsx:text': 'text typed in the command menu',
	'shell/ShellOverlays.tsx:debounced': 'text typed in the command menu',
	'record/Form.tsx:busy': 'saving',
	'record/Form.tsx:step': 'a form step: depends on answers not yet saved',
	'record/Form.tsx:stepDir': 'motion direction',
	'record/Form.tsx:round': 'a public form sent again',
	'record/Form.tsx:done': 'a public form sent',
	'record/Peek.tsx:dir': 'motion direction',
	'list/dnd.tsx:dragId': 'a card being dragged',
	'list/dnd.tsx:pending': 'an item just dropped, shown optimistically until the saved record arrives',
	'list/dnd.tsx:adding': 'a card being added',
	'list/dnd.tsx:text': 'title typed for a new card',
	'list/dnd.tsx:moved': 'motion direction',
	'list/Grid.tsx:ticked': 'rows ticked for a bulk change: one person’s selection',
	'list/Grid.tsx:height': 'measured height',
	'list/Grid.tsx:active': 'the focused cell',
	'list/Grid.tsx:editing': 'a cell being edited',
	'list/Grid.tsx:errors': 'save errors on cells',
	'list/Grid.tsx:newTitle': 'title typed for a new row',
	'list/Grid.tsx:dragging': 'a column being dragged',
	'list/Grid.tsx:collapsedGroups': 'collapsed group headers in a grouped table: one person’s screen',
	'list/columns.ts:prefs': 'column widths and order, kept per browser',
	'list/ListView.tsx:v': 'debounce helper',
	'list/ListView.tsx:searchText': 'search being typed; written to the address as `q` once typing pauses',
	'list/TreeView.tsx:collapsedNodes': 'collapsed parent nodes in a tree view: one person’s screen',
	'actions/ActionButtons.tsx:asking': 'an action’s question open',
	'actions/ActionButtons.tsx:busy': 'running',
	'actions/ListHeaderActions.tsx:asking': 'a list header action’s flow dialog open',
	'actions/ListHeaderActions.tsx:busy': 'running a list header action',
	'actions/ActionFlowDialog.tsx:input': 'answers being typed in an action modal or screen flow',
	'actions/ActionFlowDialog.tsx:trail': 'wizard screen history for Back navigation',
	'actions/ActionFlowDialog.tsx:errors': 'inline required-field validation errors before advancing',
	'actions/ActionFlowDialog.tsx:stepOutputs': 'mid-flow server/AI step outputs collected while advancing screens',
	'actions/ActionFlowDialog.tsx:stepping': 'running a screen’s mid-flow server/AI steps before advancing',
	'actions/ActionFlowDialog.tsx:stepError': 'inline error message when a screen’s mid-flow server/AI step fails',
	'actions/Notifications.tsx:open': 'the bell open',
	'actions/Share.tsx:dialog': 'which Share dialog is open (share or manage)',
	'actions/Share.tsx:ctx': 'what the person may share, from the server',
	'actions/Share.tsx:failed': 'why they can’t share',
	'actions/Share.tsx:people': 'people being picked',
	'actions/Share.tsx:emails': 'addresses typed in',
	'actions/Share.tsx:level': 'the level being picked',
	'actions/Share.tsx:note': 'a note being typed',
	'actions/Share.tsx:canEdit': 'a choice being made',
	'actions/Share.tsx:busy': 'sending',
	'actions/Share.tsx:results': 'what happened, after sending',
	'actions/Share.tsx:peopleList': 'live access list shown in Manage access dialog',
	'actions/Share.tsx:levels': 'access levels shown in Manage access dialog',
	'actions/Share.tsx:records': 'record grants shown in Manage access dialog',
	'actions/Share.tsx:requests': 'pending access requests shown in Manage access dialog',
	'actions/Share.tsx:loading': 'loading Manage access dialog',
	'actions/Share.tsx:manageError': 'error loading Manage access dialog',
	'actions/ExportButton.tsx:busy': 'exporting',
	'actions/BulkBar.tsx:editing': 'bulk change open',
	'actions/BulkBar.tsx:field': 'bulk change being set up',
	'actions/BulkBar.tsx:value': 'bulk change being set up',
	'actions/BulkBar.tsx:busy': 'saving',
	'actions/access-request-ctx.tsx:prompt': 'request-higher-access dialog open',
	'actions/RequestAccessDialog.tsx:ctx': 'available access levels and pending request state from the server',
	'actions/RequestAccessDialog.tsx:loadError': 'error loading request-access options',
	'actions/RequestAccessDialog.tsx:level': 'access level being picked in the dialog',
	'actions/RequestAccessDialog.tsx:note': 'optional note being typed in the dialog',
	'actions/RequestAccessDialog.tsx:busy': 'sending an access request',
	'fields/renderers.ts:d': 'a rendered value',
	'fields/FieldValue.tsx:custom': 'a custom render function result, loaded lazily when a field has a renderer',
	'fields/FieldEditor.tsx:search': 'text typed in a picker',
	'fields/RichFields.tsx:uploading': 'a file upload in progress',
	'fields/RichFields.tsx:uploadError': 'transient error from a failed file upload',
	'fields/RichFields.tsx:previewOpen': 'file preview lightbox modal open',
	'fields/RichFields.tsx:draft': 'in-progress rich text or JSON edit before saving',
	'record/LifecycleBar.tsx:requesting': 'approval request modal open for a lifecycle transition',
	'record/LifecycleBar.tsx:deciding': 'approve or reject confirmation modal open',
	'record/LifecycleBar.tsx:note': 'optional note being typed for an approval request or decision',
	'list/phone.ts:narrow': 'measured container width of an embedded list block, for responsive layout',
	'page/DesignGrid.tsx:local': 'a block just moved or resized, shown until the saved page arrives',
	'page/DesignGrid.tsx:resizing': 'a block being resized',
	'page/DesignGrid.tsx:dragging': 'a block being dragged',
	'page/DesignGrid.tsx:drop': 'where a dragged block would land',
	'page/DesignGrid.tsx:said': 'what was just done, for screen readers',
	'page/DesignGrid.tsx:focus': 'where focus goes after a keyboard move',
	'page/ConnectionsBlock.tsx:options': 'transient OAuth connect option values before starting sign-in',
	'page/ConnectionsBlock.tsx:apiKey': 'transient API key input before submitting connection',
	'page/ConnectionsBlock.tsx:site': 'transient site/domain input before submitting connection',
	'page/ConnectionsBlock.tsx:showOptions': 'transient advanced options drawer toggle on a connection card',
	'shell/DesignNavList.tsx:local': 'a menu tab just reordered, shown until the saved app arrives',
	'shell/DesignNavList.tsx:dragging': 'a menu tab being dragged',
	'shell/DesignNavList.tsx:drop': 'where a dragged menu tab would land',
	'shell/DesignNavList.tsx:said': 'what was just moved in the menu, for screen readers',
	'shell/DesignNavList.tsx:focusKey': 'where focus goes after a keyboard menu move',
};

function files(dir: string): string[] {
	return readdirSync(dir).flatMap((f) => {
		const p = join(dir, f);
		return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) ? [p] : [];
	});
}

describe('the address holds the state (§11.6.5)', () => {
	const root = new URL('.', import.meta.url).pathname;
	const found: string[] = [];
	for (const file of files(root)) {
		const src = readFileSync(file, 'utf8');
		for (const m of src.matchAll(/const \[(\w+),\s*\w+\]\s*=\s*useState\b/g))
			found.push(`${file.slice(root.length)}:${m[1]}`);
	}

	it('keeps no unlisted component state', () => {
		const unlisted = found.filter((k) => !(k in LOCAL_STATE));
		expect(
			unlisted,
			'State that changes what a screen shows belongs in the address (useAddress); if it is one person’s screen or a moment, list it in LOCAL_STATE with why.',
		).toEqual([]);
	});

	it('lists nothing that is gone', () => {
		expect(Object.keys(LOCAL_STATE).filter((k) => !found.includes(k))).toEqual([]);
	});
});
