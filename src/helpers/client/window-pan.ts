// Moving a time window through time without changing its length.
//
// A chart shows one window; the reader wants to see the one before it. The
// window keeps its span and slides, so "24 hours ending now" becomes "the 24
// hours before that", and a later step brings it back. It never slides past
// the present: a window that would end in the future is pinned to end now.

export type TimeWindow = { start: Date; end: Date };

const MIN_SPAN_MS = 60 * 1000;

/** The window's length, never below a minute so a degenerate window still moves. */
export function windowSpanMs(window: TimeWindow): number {
	return Math.max(MIN_SPAN_MS, window.end.getTime() - window.start.getTime());
}

/** Whether the window already ends at (or within a minute of) the present. */
export function windowAtPresent(window: TimeWindow, now: Date = new Date()): boolean {
	return window.end.getTime() >= now.getTime() - MIN_SPAN_MS;
}

/**
 * The window shifted by `fraction` of its own span: negative for earlier,
 * positive for later. A later shift stops at the present.
 */
export function panWindow(window: TimeWindow, fraction: number, now: Date = new Date()): TimeWindow {
	const span = windowSpanMs(window);
	const delta = Math.round(span * fraction);
	let end = window.end.getTime() + delta;
	if (end > now.getTime()) end = now.getTime();
	return { start: new Date(end - span), end: new Date(end) };
}

/** "24 h", "7 d", "3 h 30 min": the span as a person would say it. */
export function describeSpan(window: TimeWindow): string {
	const minutes = Math.round(windowSpanMs(window) / 60000);
	if (minutes < 60) return `${minutes} min`;
	const hours = Math.round(minutes / 60);
	if (hours < 48) return `${hours} h`;
	const days = Math.round(hours / 24);
	return `${days} d`;
}
