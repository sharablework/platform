/**
 * Copy link (§11.6.5): the address of exactly this screen (page, list, filters, sort, the record open beside it), for
 * anyone who already has access. In the preview it points at the published app. It says who copied it (`from`), so
 * someone who can't open it asks them (§11.6.6).
 */

import { Button, notify, Tooltip } from '@sharablework/ui';
import { IconLink } from '@tabler/icons-react';
import { useLocation } from 'react-router';
import { linkToScreen } from '../address.ts';
import { useRuntimeEnv } from '../env.tsx';

export function useScreenLink(): () => string {
	const env = useRuntimeEnv();
	const location = useLocation();
	return () =>
		linkToScreen(
			{ origin: window.location.origin, pathname: location.pathname, search: location.search },
			env.root ?? '',
			env.shareRoot ?? env.root,
			env.runtime.currentMember,
		);
}

export async function copyText(text: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		return false;
	}
}

export function CopyLinkButton({ size = 'icon', label = 'Copy link' }: { size?: 'icon' | 'icon-sm'; label?: string }) {
	const link = useScreenLink();
	const env = useRuntimeEnv();
	const inPreview = Boolean(env.shareRoot && env.shareRoot !== env.root);
	return (
		<Tooltip label={inPreview ? `${label} to the published app` : label}>
			<Button
				variant="ghost"
				size={size}
				aria-label={label}
				onClick={async () => {
					const url = link();
					if (await copyText(url)) notify('Link copied', { description: 'It opens this screen, as you see it now.' });
					else notify("Couldn't copy the link", { tone: 'danger', description: url });
				}}
			>
				<IconLink className="size-4" />
			</Button>
		</Tooltip>
	);
}
