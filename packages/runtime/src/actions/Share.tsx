/**
 * Share & Link (§11.6.3, §11.6.5): one Link control in the published app header and peek panel.
 *
 * - For public apps ("Anyone with the link"), or in preview / anonymous visits, clicking the link icon copies the
 *   screen URL in one click.
 * - For non-public published apps, clicking the link icon opens a menu: **Copy link**, **Share with people…** (send
 *   this screen or record through the sharing pipeline), and—for builders—**Manage access…** (live access list,
 *   pending requests, and single-record shares).
 */

import {
	Button,
	Checkbox,
	Chip,
	Combobox,
	Dialog,
	DialogContent,
	DialogFooter,
	Field,
	Menu,
	MenuContent,
	MenuItem,
	MenuSeparator,
	MenuTrigger,
	notify,
	Textarea,
	Tooltip,
} from '@sharablework/ui';
import { IconCheck, IconLink, IconSend, IconTrash, IconUsers, IconX } from '@tabler/icons-react';
import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { linkToScreen } from '../address.ts';
import { useRuntimeEnv } from '../env.tsx';
import { parsePeek } from '../peek.tsx';
import { CopyLinkButton, copyText, useScreenLink } from './CopyLink.tsx';

export interface SharePerson {
	id: string;
	kind: 'member' | 'guest';
	email: string;
	name?: string;
	level: string;
	addedBy?: string;
	invite?: { state: 'pending' | 'expired'; sentAt?: string };
}

export interface ShareAccessRequest {
	id: string;
	email: string;
	name: string;
	note?: string;
	requestedLevel?: string;
	requestedLevelLabel?: string;
}

export interface ShareRecordGrant {
	id: string;
	email: string;
	name?: string;
	recordType: string;
	recordId: string;
	title?: string;
	level: 'view' | 'edit';
	addedBy?: string;
}

export interface ShareManageAdapter {
	people(): Promise<{
		people: SharePerson[];
		levels: { value: string; label: string; guests: boolean }[];
		records?: ShareRecordGrant[];
	}>;
	requests(): Promise<{ items: ShareAccessRequest[] }>;
	setLevel(id: string, level: string): Promise<void>;
	remove(id: string): Promise<void>;
	decide(id: string, approve: boolean): Promise<void>;
	removeRecord(id: string): Promise<void>;
}

/** What the app's host does for Share: the server's pipeline (§11.6.1). */
export interface ShareAdapter {
	context(): Promise<ShareContext>;
	send(input: ShareRequest): Promise<{ results: ShareOutcome[] }>;
	/** Present for builders of the app: manage the live access list and pending requests from inside the app. */
	manage?: ShareManageAdapter;
}

export interface ShareContext {
	builder: boolean;
	invite: 'teammates' | 'everyone' | 'nobody';
	levels: { value: string; label: string; guests: boolean }[];
}

export interface ShareRequest {
	people: string[];
	level?: string;
	note?: string;
	/** The screen, inside the app (`/r/deal/7?open=…`). */
	path: string;
	title?: string;
	record?: { type: string; id: string };
	recordLevel?: 'view' | 'edit';
}

export interface ShareOutcome {
	person: string;
	email?: string;
	name?: string;
	outcome: 'added' | 'updated' | 'unchanged' | 'blocked' | 'invalid';
	reason?: string;
	emailed?: boolean;
	recordGranted?: 'view' | 'edit';
	recordHidden?: boolean;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** This screen's path inside the app, as Copy link would give it, without the origin and the app's address. */
function useScreenPath(): string {
	const env = useRuntimeEnv();
	const location = useLocation();
	const root = env.root ?? '';
	const url = new URL(
		linkToScreen({ origin: 'https://x', pathname: location.pathname, search: location.search }, root),
	);
	const path = url.pathname.startsWith(root) ? url.pathname.slice(root.length) : url.pathname;
	return `${path}${url.search}`;
}

/**
 * Unified Link button in the published app header and peek panel:
 * - Public apps (and previews / anonymous visitors): one-click Copy link.
 * - Non-public published apps (signed-in users): dropdown menu with Copy link, Share with people…, and (for builders)
 *   Manage access….
 */
export function ShareLinkButton({
	size = 'icon',
	record,
	title,
}: {
	size?: 'icon' | 'icon-sm';
	/** The screen is this record (the peek panel, a record's page). */
	record?: { type: string; id: string; canChange?: boolean };
	/** What the screen is called, for the email. */
	title?: string;
}) {
	const env = useRuntimeEnv();
	const location = useLocation();
	const link = useScreenLink();
	const [dialog, setDialog] = useState<'share' | 'manage' | null>(null);
	const inPreview = Boolean(env.shareRoot && env.shareRoot !== env.root);
	const isPublic = env.runtime.audience === 'public';

	if (!env.share || inPreview || isPublic) {
		return <CopyLinkButton size={size} />;
	}

	const at: { type: string; id: string; canChange?: boolean } | undefined =
		record ?? onScreen(location.pathname.slice((env.root ?? '').length), location.search);
	const shown = at && {
		...at,
		canChange:
			at.canChange ??
			Boolean(
				env.runtime.recordTypes[at.type]?.operations.update ||
					env.runtime.recordTypes[at.type]?.editableRecords?.ids.includes(at.id),
			),
	};

	const copy = async () => {
		const url = link();
		if (await copyText(url)) notify('Link copied', { description: 'It opens this screen, as you see it now.' });
		else notify("Couldn't copy the link", { tone: 'danger', description: url });
	};

	return (
		<>
			<Menu>
				<Tooltip label="Share or copy link">
					<MenuTrigger asChild>
						<Button variant="ghost" size={size} aria-label="Share">
							<IconLink className="size-4" />
						</Button>
					</MenuTrigger>
				</Tooltip>
				<MenuContent align="end">
					<MenuItem icon={<IconLink className="size-4" />} onSelect={() => void copy()}>
						Copy link
					</MenuItem>
					<MenuItem icon={<IconSend className="size-4" />} onSelect={() => setDialog('share')}>
						Share with people…
					</MenuItem>
					{env.share.manage && (
						<>
							<MenuSeparator />
							<MenuItem icon={<IconUsers className="size-4" />} onSelect={() => setDialog('manage')}>
								Manage access…
							</MenuItem>
						</>
					)}
				</MenuContent>
			</Menu>
			<Dialog open={dialog !== null} onOpenChange={(o) => !o && setDialog(null)}>
				{dialog === 'share' && <ShareForm record={shown || undefined} title={title} onDone={() => setDialog(null)} />}
				{dialog === 'manage' && env.share.manage && (
					<ManageAccessForm
						manage={env.share.manage}
						onShareMore={() => setDialog('share')}
						onDone={() => setDialog(null)}
					/>
				)}
			</Dialog>
		</>
	);
}

/** Kept as an alias for direct callers; renders the same unified Link/Share control. */
export const ShareButton = ShareLinkButton;

function ShareForm({
	record,
	title,
	onDone,
}: {
	record?: { type: string; id: string; canChange?: boolean };
	title?: string;
	onDone: () => void;
}) {
	const env = useRuntimeEnv();
	const share = env.share as ShareAdapter;
	const path = useScreenPath();
	const [ctx, setCtx] = useState<ShareContext | null>(null);
	const [failed, setFailed] = useState<string | null>(null);
	const [people, setPeople] = useState<string[]>([]);
	const [emails, setEmails] = useState<Record<string, string>>({});
	const [level, setLevel] = useState<string | null>(null);
	const [note, setNote] = useState('');
	const [canEdit, setCanEdit] = useState(false);
	const [busy, setBusy] = useState(false);
	const [results, setResults] = useState<ShareOutcome[] | null>(null);

	useEffect(() => {
		let live = true;
		share.context().then(
			(c) => {
				if (!live) return;
				setCtx(c);
				setLevel(c.levels[0]?.value ?? null);
			},
			(e: unknown) => live && setFailed(e instanceof Error ? e.message : "You can't share this app."),
		);
		return () => {
			live = false;
		};
	}, [share]);

	const options = [
		...env.runtime.members.map((m) => ({ value: m.id, label: m.displayName })),
		...Object.entries(emails).map(([value, label]) => ({ value, label })),
	];
	const who = ctx?.builder
		? 'Add people by name or email address.'
		: ctx?.invite === 'everyone'
			? 'Add anyone by name or email address.'
			: ctx?.invite === 'teammates'
				? 'Add teammates by name or email. People outside your workspace need a builder to add them.'
				: 'They need access to this app already. Others can ask for it when they open the link.';

	const send = async () => {
		if (!people.length) return;
		setBusy(true);
		try {
			const r = await share.send({
				people,
				...(level ? { level } : {}),
				...(note.trim() ? { note: note.trim() } : {}),
				path,
				...(title ? { title } : {}),
				...(record ? { record: { type: record.type, id: record.id } } : {}),
				...(record && canEdit ? { recordLevel: 'edit' as const } : {}),
			});
			const stopped = r.results.filter((x) => x.outcome === 'blocked' || x.outcome === 'invalid' || x.recordHidden);
			if (stopped.length === 0) {
				const n = r.results.length;
				notify(
					n === 1
						? `Shared with ${nameOf(r.results[0] as ShareOutcome, env.runtime.members)}`
						: `Shared with ${n} people`,
					{
						description: r.results.every((x) => x.emailed !== false)
							? 'They get an email with a link to this screen.'
							: undefined,
					},
				);
				onDone();
				return;
			}
			setResults(r.results);
		} catch (e) {
			notify("Couldn't share", { tone: 'danger', description: e instanceof Error ? e.message : undefined });
		} finally {
			setBusy(false);
		}
	};

	return (
		<DialogContent
			title={title ? `Share “${title}”` : `Share ${env.runtime.app.name}`}
			description={ctx ? who : undefined}
		>
			{failed ? (
				<p className="text-sm text-muted">{failed}</p>
			) : results ? (
				<div className="flex flex-col gap-3">
					<ul className="flex flex-col gap-2 text-sm">
						{results.map((r) => (
							<li key={r.person}>
								<span className="font-medium">{nameOf(r, env.runtime.members)}</span>{' '}
								<span className="text-muted">
									{r.outcome === 'blocked' || r.outcome === 'invalid' || r.recordHidden
										? r.reason
										: r.recordGranted
											? 'Shared, with this record.'
											: 'Shared.'}
								</span>
							</li>
						))}
					</ul>
					<DialogFooter>
						<Button variant="primary" onClick={onDone}>
							Done
						</Button>
					</DialogFooter>
				</div>
			) : (
				<form
					className="flex flex-col gap-4"
					onSubmit={(e) => {
						e.preventDefault();
						void send();
					}}
				>
					<Field label="People">
						{({ id }) => (
							<Combobox
								id={id}
								multiple
								options={options}
								value={people}
								onChange={setPeople}
								placeholder="Name or email address"
								onCreate={(text) => {
									const email = text.trim().toLowerCase();
									if (!EMAIL.test(email)) {
										notify(`“${text}” isn't an email address`, { tone: 'danger' });
										return;
									}
									setEmails((x) => ({ ...x, [email]: email }));
									setPeople((x) => (x.includes(email) ? x : [...x, email]));
								}}
								createLabel={(text) => `Add ${text}`}
								emptyText="Type an email address to add someone new."
							/>
						)}
					</Field>
					{ctx && ctx.levels.length > 1 && (
						<Field label="They can">
							{({ id }) => (
								<Combobox
									id={id}
									options={ctx.levels.map((l) => ({ value: l.value, label: l.label }))}
									value={level}
									onChange={setLevel}
									clearable={false}
								/>
							)}
						</Field>
					)}
					{record?.canChange && (
						<div className="flex items-center gap-2 text-sm">
							<Checkbox id="share-can-edit" checked={canEdit} onCheckedChange={(v) => setCanEdit(v === true)} />
							<label htmlFor="share-can-edit">Let them change this record</label>
						</div>
					)}
					<Field label="Note">
						{({ id }) => (
							<Textarea
								id={id}
								value={note}
								onChange={(e) => setNote(e.target.value)}
								placeholder="Optional: why you're sending it"
								rows={2}
							/>
						)}
					</Field>
					<DialogFooter>
						<Button variant="ghost" onClick={onDone}>
							Cancel
						</Button>
						<Button type="submit" variant="primary" loading={busy} disabled={!ctx || people.length === 0}>
							Send
						</Button>
					</DialogFooter>
				</form>
			)}
		</DialogContent>
	);
}

function ManageAccessForm({
	manage,
	onShareMore,
	onDone,
}: {
	manage: ShareManageAdapter;
	onShareMore: () => void;
	onDone: () => void;
}) {
	const env = useRuntimeEnv();
	const share = env.share as ShareAdapter;
	const [peopleList, setPeopleList] = useState<SharePerson[]>([]);
	const [levels, setLevels] = useState<{ value: string; label: string; guests: boolean }[]>([]);
	const [records, setRecords] = useState<ShareRecordGrant[]>([]);
	const [requests, setRequests] = useState<ShareAccessRequest[]>([]);
	const [loading, setLoading] = useState(true);
	const [manageError, setManageError] = useState<string | null>(null);

	const reload = useCallback(async () => {
		try {
			const [p, r] = await Promise.all([manage.people(), manage.requests()]);
			setPeopleList(p.people);
			setLevels(p.levels);
			setRecords(p.records ?? []);
			setRequests(r.items);
			setManageError(null);
		} catch (e) {
			setManageError(e instanceof Error ? e.message : "Couldn't load access list.");
		} finally {
			setLoading(false);
		}
	}, [manage]);

	useEffect(() => {
		void reload();
	}, [reload]);

	const act = async (fn: () => Promise<void>, doneMsg?: string) => {
		try {
			await fn();
			if (doneMsg) notify(doneMsg);
			await reload();
		} catch (e) {
			notify("Couldn't update access", { tone: 'danger', description: e instanceof Error ? e.message : undefined });
		}
	};

	return (
		<DialogContent
			title={`Manage access to ${env.runtime.app.name}`}
			description="People explicitly added to this app and open requests for access. Changes apply right away."
		>
			{loading ? (
				<p className="text-sm text-muted">Loading…</p>
			) : manageError ? (
				<p className="text-sm text-danger-text">{manageError}</p>
			) : (
				<div className="flex flex-col gap-4">
					{requests.length > 0 && (
						<div className="flex flex-col gap-2">
							<h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Asking to come in</h3>
							<ul className="flex flex-col gap-2">
								{requests.map((r) => (
									<li key={r.id} className="flex items-center justify-between gap-2 text-sm">
										<div className="min-w-0">
											<div className="flex flex-wrap items-center gap-1.5">
												<span className="truncate font-medium">
													{r.name} <span className="font-normal text-muted">({r.email})</span>
												</span>
												{r.requestedLevelLabel && <Chip color="blue">Asking for {r.requestedLevelLabel}</Chip>}
											</div>
											{r.note && <div className="truncate text-xs text-muted">“{r.note}”</div>}
										</div>
										<div className="flex shrink-0 items-center gap-1">
											<Button
												size="sm"
												variant="primary"
												onClick={() => void act(() => manage.decide(r.id, true), `Approved ${r.name}`)}
											>
												<IconCheck className="size-3.5" /> {r.requestedLevelLabel ? 'Approve' : 'Let in'}
											</Button>
											<Button
												size="sm"
												variant="ghost"
												onClick={() => void act(() => manage.decide(r.id, false), `Declined ${r.name}`)}
											>
												<IconX className="size-3.5" /> No
											</Button>
										</div>
									</li>
								))}
							</ul>
						</div>
					)}

					<div className="flex flex-col gap-2">
						<h3 className="text-xs font-semibold uppercase tracking-wide text-muted">People with direct access</h3>
						{peopleList.length === 0 ? (
							<p className="text-sm text-muted">Nobody added individually yet.</p>
						) : (
							<ul className="flex max-h-60 flex-col gap-2 overflow-y-auto pr-1">
								{peopleList.map((p) => {
									const allowed = levels.filter((l) => p.kind === 'member' || l.guests);
									return (
										<li key={p.id} className="flex items-center justify-between gap-2 text-sm">
											<div className="min-w-0">
												<div className="flex items-center gap-1.5">
													<span className="truncate font-medium">{p.name ?? p.email}</span>
													{p.kind === 'guest' && <Chip>Guest</Chip>}
													{p.invite && (
														<Chip color={p.invite.state === 'expired' ? 'amber' : 'blue'}>
															{p.invite.state === 'expired' ? 'Expired' : 'Invited'}
														</Chip>
													)}
												</div>
												{p.name && <div className="truncate text-xs text-muted">{p.email}</div>}
											</div>
											<div className="flex shrink-0 items-center gap-1.5">
												{p.invite && (
													<Button
														size="sm"
														variant="ghost"
														onClick={() =>
															void act(
																() => share.send({ people: [p.email], path: '/' }).then(() => undefined),
																`Resent invitation to ${p.email}`,
															)
														}
													>
														Resend
													</Button>
												)}
												{allowed.length > 1 ? (
													<div className="w-32">
														<Combobox
															options={allowed.map((l) => ({ value: l.value, label: l.label }))}
															value={p.level}
															onChange={(v) => v && v !== p.level && void act(() => manage.setLevel(p.id, v))}
															clearable={false}
														/>
													</div>
												) : (
													<span className="text-xs text-muted">
														{levels.find((l) => l.value === p.level)?.label ?? p.level}
													</span>
												)}
												<Tooltip label="Remove">
													<Button
														variant="ghost"
														size="icon-sm"
														aria-label={`Remove ${p.name ?? p.email}`}
														onClick={() => void act(() => manage.remove(p.id), `Removed ${p.name ?? p.email}`)}
													>
														<IconTrash className="size-4 text-danger-text" />
													</Button>
												</Tooltip>
											</div>
										</li>
									);
								})}
							</ul>
						)}
					</div>

					{records.length > 0 && (
						<div className="flex flex-col gap-2">
							<h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Records shared on their own</h3>
							<ul className="flex max-h-40 flex-col gap-2 overflow-y-auto pr-1">
								{records.map((r) => (
									<li key={r.id} className="flex items-center justify-between gap-2 text-sm">
										<div className="min-w-0">
											<div className="truncate font-medium">{r.title ?? `${r.recordType} ${r.recordId}`}</div>
											<div className="truncate text-xs text-muted">
												{r.name ?? r.email} · {r.level === 'edit' ? 'can change' : 'can view'}
											</div>
										</div>
										<Tooltip label="Stop sharing this record">
											<Button
												variant="ghost"
												size="icon-sm"
												aria-label={`Stop sharing ${r.title ?? r.recordId}`}
												onClick={() => void act(() => manage.removeRecord(r.id), 'Stopped sharing record')}
											>
												<IconTrash className="size-4 text-danger-text" />
											</Button>
										</Tooltip>
									</li>
								))}
							</ul>
						</div>
					)}

					<DialogFooter>
						<Button variant="ghost" onClick={onShareMore}>
							Share with someone new
						</Button>
						<Button variant="primary" onClick={onDone}>
							Done
						</Button>
					</DialogFooter>
				</div>
			)}
		</DialogContent>
	);
}

/** The record a screen shows, if it shows one: `?open=deal:7` beside a list, or `/r/deal/7`. */
function onScreen(path: string, search: string): { type: string; id: string } | undefined {
	const peek = parsePeek(new URLSearchParams(search).get('open'));
	if (peek) return { type: peek.recordType, id: peek.id };
	const m = /^\/r\/([^/]+)\/([^/]+)/.exec(path);
	return m && m[2] !== 'new' ? { type: decodeURIComponent(m[1] ?? ''), id: decodeURIComponent(m[2] ?? '') } : undefined;
}

function nameOf(r: ShareOutcome, members: { id: string; displayName: string }[]): string {
	return r.name ?? members.find((m) => m.id === r.person)?.displayName ?? r.email ?? r.person;
}
