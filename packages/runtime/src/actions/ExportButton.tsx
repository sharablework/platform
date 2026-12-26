/**
 * Export a list (§13.4): what the list shows now as a CSV or Parquet file, made in the background. A toast says when
 * it is ready (§7.9.4).
 */

import type { Filter, SortSpec } from '@sharablework/metadata';
import { api } from '@sharablework/renderer';
import { Button, Menu, MenuContent, MenuItem, MenuTrigger, notify, Tooltip } from '@sharablework/ui';
import { IconDownload } from '@tabler/icons-react';
import { useState } from 'react';

interface ExportRun {
	id: string;
	status: 'queued' | 'running' | 'completed' | 'failed';
	rows?: number;
	error?: string;
	truncated?: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function ExportButton({
	base,
	recordType,
	filter,
	search,
	sort,
	disabled,
	disabledReason,
}: {
	base: string;
	recordType: string;
	filter?: Filter;
	search?: string;
	sort?: SortSpec[];
	disabled?: boolean;
	disabledReason?: string;
}) {
	const [busy, setBusy] = useState(false);
	if (disabled) {
		return (
			<Tooltip label={disabledReason ?? "You don't have permission to export"}>
				<Button variant="ghost" size="icon" aria-label="Export" disabled>
					<IconDownload className="size-4" />
				</Button>
			</Tooltip>
		);
	}
	const run = async (format: 'csv' | 'parquet') => {
		setBusy(true);
		try {
			let r = await api.post<ExportRun>(`${base}/_exports`, {
				recordType,
				format,
				...(filter ? { filter } : {}),
				...(search ? { search } : {}),
				...(sort?.length ? { sort } : {}),
			});
			for (let i = 0; i < 240 && (r.status === 'queued' || r.status === 'running'); i++) {
				await sleep(i < 5 ? 500 : 1500);
				r = await api.get<ExportRun>(`${base}/_exports/${r.id}`);
			}
			if (r.status !== 'completed') throw new Error(r.error ?? 'The export is taking a while. Try again in a minute.');
			const href = `${base}/_exports/${r.id}/file`;
			const download = () => {
				const a = document.createElement('a');
				a.href = href;
				a.rel = 'noopener';
				document.body.appendChild(a);
				a.click();
				a.remove();
			};
			download();
			notify(`Your ${format === 'csv' ? 'CSV' : 'Parquet'} file is ready`, {
				tone: 'success',
				description: r.truncated ? `Only the first ${r.rows} rows fit in one export.` : `${r.rows ?? 0} rows.`,
				action: { label: 'Download again', onClick: download },
			});
		} catch (e) {
			notify("Couldn't export", { tone: 'danger', description: (e as Error).message });
		} finally {
			setBusy(false);
		}
	};
	return (
		<Menu>
			<Tooltip label="Export">
				<MenuTrigger asChild>
					<Button variant="ghost" size="icon" aria-label="Export" loading={busy}>
						<IconDownload className="size-4" />
					</Button>
				</MenuTrigger>
			</Tooltip>
			<MenuContent>
				<MenuItem onSelect={() => void run('csv')}>CSV, for spreadsheets</MenuItem>
				<MenuItem onSelect={() => void run('parquet')}>Parquet, for data tools</MenuItem>
			</MenuContent>
		</Menu>
	);
}
