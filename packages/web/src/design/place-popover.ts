/** Where design mode's settings popover goes (§7.8): beside the part it changes when there's room. */

export const POPOVER_WIDTH = 360;
const GAP = 12;
const EDGE = 8;

/** Where the popover goes for a part at `r`, given its own height: beside, else over the part's right edge. */
export function placePopover(
	r: { top: number; left: number; right: number; bottom: number },
	height: number,
	view: { width: number; height: number },
	width = POPOVER_WIDTH,
): { top: number; left: number } {
	const clampTop = (t: number) => Math.max(EDGE, Math.min(t, view.height - height - EDGE));
	if (r.right + GAP + width <= view.width - EDGE) return { top: clampTop(r.top), left: r.right + GAP };
	if (r.left - GAP - width >= EDGE) return { top: clampTop(r.top), left: r.left - GAP - width };
	return {
		top: clampTop(Math.max(r.top + GAP, EDGE)),
		left: Math.max(EDGE, Math.min(r.right - width - GAP, view.width - width - EDGE)),
	};
}
