/**
 * The peek panel (§7.9.1): the record opened from a list, beside it. Arrow keys (or J and K) move through the
 * list's records; Escape closes it; the full page is one click away.
 */

import { useRecord } from '@sharablework/renderer';
import { Button, Kbd, Tooltip } from '@sharablework/ui';
import { IconArrowsMaximize, IconChevronDown, IconChevronUp, IconX } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ShareLinkButton } from '../actions/Share.tsx';
import { useRuntimeEnv } from '../env.tsx';
import { usePeek, usePeekSequence } from '../peek.tsx';
import { recordTitle } from '../util.ts';
import { DetailSkeleton, RecordBody } from './Detail.tsx';

export function PeekPanel() {
	const env = useRuntimeEnv();
	const { current, open, close } = usePeek();
	const sequence = usePeekSequence();
	const rt = current ? env.runtime.recordTypes[current.recordType] : undefined;
	const q = useRecord(env.source, current?.recordType ?? '', current?.id);
	// J and K: the next record comes in from the direction moved (§7.9.3).
	const [dir, setDir] = useState<1 | -1 | 0>(0);
	const step = (n: 1 | -1) => {
		if (!current) return;
		const next = sequence.neighbour(current, n);
		if (!next) return;
		setDir(n);
		open(current.recordType, next);
	};
	useEffect(() => {
		if (!current) return;
		const onKey = (e: KeyboardEvent) => {
			const t = e.target as HTMLElement;
			if (t.closest('input, textarea, [contenteditable="true"], [role="dialog"], [role="menu"], [role="listbox"]'))
				return;
			if (e.key === 'Escape') close();
			// The grid uses the arrow keys itself; J and K always step through records.
			const inGrid = t.closest('[role="grid"]');
			if (e.key === 'j' || (e.key === 'ArrowDown' && !inGrid)) {
				e.preventDefault();
				step(1);
			}
			if (e.key === 'k' || (e.key === 'ArrowUp' && !inGrid)) {
				e.preventDefault();
				step(-1);
			}
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});
	if (!current) return null;
	return (
		<aside
			aria-label="Record"
			className="animate-panel fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-line bg-bg shadow-ui-lg sm:w-[min(560px,92vw)]"
		>
			<div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-line px-3">
				<div className="flex items-center gap-1">
					<Tooltip
						label={
							<span className="flex items-center gap-1">
								Previous <Kbd>K</Kbd>
							</span>
						}
					>
						<Button variant="ghost" size="icon-sm" aria-label="Previous record" onClick={() => step(-1)}>
							<IconChevronUp className="size-4" />
						</Button>
					</Tooltip>
					<Tooltip
						label={
							<span className="flex items-center gap-1">
								Next <Kbd>J</Kbd>
							</span>
						}
					>
						<Button variant="ghost" size="icon-sm" aria-label="Next record" onClick={() => step(1)}>
							<IconChevronDown className="size-4" />
						</Button>
					</Tooltip>
					{rt && <span className="ml-1 text-xs font-medium text-muted">{rt.label}</span>}
				</div>
				<div className="flex items-center gap-1">
					<ShareLinkButton size="icon-sm" title={rt && q.data ? recordTitle(rt, q.data) : undefined} />
					<Tooltip label="Open full page">
						<Button asChild variant="ghost" size="icon-sm" aria-label="Open full page">
							<Link to={env.recordPath(current.recordType, current.id)}>
								<IconArrowsMaximize className="size-4" />
							</Link>
						</Button>
					</Tooltip>
					<Tooltip
						label={
							<span className="flex items-center gap-1">
								Close <Kbd>Esc</Kbd>
							</span>
						}
					>
						<Button variant="ghost" size="icon-sm" aria-label="Close" onClick={close}>
							<IconX className="size-4" />
						</Button>
					</Tooltip>
				</div>
			</div>
			<div className="flex-1 overflow-y-auto p-5">
				{!rt ? (
					<p className="text-sm text-muted">This isn't part of the app.</p>
				) : q.isPending ? (
					<DetailSkeleton />
				) : q.data ? (
					<div key={current.id} className={dir > 0 ? 'animate-from-below' : dir < 0 ? 'animate-from-above' : undefined}>
						<RecordBody rt={rt} row={q.data} compact scope="peek" />
					</div>
				) : (
					<p className="text-sm text-muted">This record isn't here any more.</p>
				)}
			</div>
		</aside>
	);
}
