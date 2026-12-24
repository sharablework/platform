/** Phone layouts (§7.9.1) start under 640 px, or whenever an embedded block's container is narrow. */
import { type RefObject, useEffect, useState, useSyncExternalStore } from 'react';

function subscribeWidth(cb: () => void) {
	window.addEventListener('resize', cb);
	return () => window.removeEventListener('resize', cb);
}
/** Under 640 px: phone layouts (§7.9.1). */
export function usePhone(): boolean {
	return useSyncExternalStore(
		subscribeWidth,
		() => window.innerWidth < 640,
		() => false,
	);
}

/** Whether a container element is narrower than `threshold` px (for embedded dashboard blocks). */
export function useNarrowContainer(ref: RefObject<HTMLElement | null>, enabled: boolean, threshold = 560): boolean {
	const [narrow, setNarrow] = useState(false);
	useEffect(() => {
		if (!enabled) {
			setNarrow(false);
			return;
		}
		const el = ref.current;
		if (!el) return;
		const check = (w: number) => setNarrow(w > 0 && w < threshold);
		check(el.clientWidth);
		if (typeof ResizeObserver === 'undefined') return;
		const ro = new ResizeObserver((entries) => {
			const w = entries[0]?.contentRect.width;
			if (w !== undefined) check(w);
		});
		ro.observe(el);
		return () => ro.disconnect();
	}, [ref, enabled, threshold]);
	return narrow;
}
