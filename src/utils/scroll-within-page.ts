// SHIELD: bring an element into view by scrolling only the area it sits in.
//
// Element.scrollIntoView scrolls every scrollable ancestor, including ones
// whose overflow is hidden. The app shell is a screen-high frame with
// overflow hidden and each page scrolls in its own area inside it, so
// scrollIntoView on a section lower down also slid the whole frame up,
// leaving a blank band below the app (Policies & rules → Sensitive data).
// This scrolls the nearest ancestor that actually scrolls (overflow-y auto or
// scroll, with content taller than it), and the window only when there is
// none.

export type ScrollBlock = "start" | "center" | "nearest";

function scrollsVertically(el: Element): boolean {
	if (typeof window === "undefined") return false;
	const { overflowY } = window.getComputedStyle(el);
	return (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") && el.scrollHeight > el.clientHeight;
}

/** The nearest ancestor of `el` that scrolls vertically, or null for the window. */
export function scrollContainerOf(el: Element): HTMLElement | null {
	for (let node = el.parentElement; node; node = node.parentElement) {
		if (node === document.body || node === document.documentElement) return null;
		if (scrollsVertically(node)) return node;
	}
	return null;
}

/** Where to scroll a container so `el` is at `block`; null when nothing needs to move. */
export function targetScrollTop(
	current: number,
	viewHeight: number,
	elTop: number,
	elHeight: number,
	block: ScrollBlock
): number | null {
	if (block === "start") return current + elTop;
	if (block === "center") return current + elTop - (viewHeight - elHeight) / 2;
	// nearest: move only when it is not already wholly in view.
	if (elTop >= 0 && elTop + elHeight <= viewHeight) return null;
	return elTop < 0 || elHeight > viewHeight ? current + elTop : current + elTop + elHeight - viewHeight;
}

export function scrollWithinPage(el: Element | null | undefined, options: { block?: ScrollBlock; behavior?: ScrollBehavior } = {}) {
	if (!el || typeof window === "undefined") return;
	const block = options.block ?? "start";
	const behavior = options.behavior ?? "auto";
	const container = scrollContainerOf(el);
	const rect = el.getBoundingClientRect();
	if (container) {
		const box = container.getBoundingClientRect();
		const top = targetScrollTop(container.scrollTop, container.clientHeight, rect.top - box.top, rect.height, block);
		if (top !== null) container.scrollTo({ top: Math.max(0, top), behavior });
		return;
	}
	const top = targetScrollTop(window.scrollY, window.innerHeight, rect.top, rect.height, block);
	if (top !== null) window.scrollTo({ top: Math.max(0, top), behavior });
}
