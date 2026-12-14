import { runtimeEventsHref, windowCovering } from "@/lib/security/runtime-events/shared";
import type { RaspQueueItem } from "./queue";

// SHIELD: where "open" goes for a group of attacks. An Edge group opens Edge's
// events for that app and path, where the clients are and an address can be
// blocked. An SDK group opens the decision queue on that group alone. Pure and
// client-safe.

export const RASP_DECISIONS_PATH = "/compliance/rasp-decisions";

/** A group's key, as queueKeyString in queue.ts writes it; that file is server-side. */
export const raspGroupKey = (k: { app: string; attack: string; rule: string; route: string }): string => JSON.stringify([k.app, k.attack, k.rule, k.route]);

/** Edge records only a path's first segment, so that is what it can be filtered by. */
const firstSegment = (route: string): string => {
	const match = route.match(/^\/[A-Za-z0-9._~-]{1,64}(?=\/|$)/);
	return match ? match[0] : "";
};

export function raspGroupHref(item: Pick<RaspQueueItem, "app" | "attack" | "route" | "source" | "key"> & { firstSeen?: string }, now = Date.now()): string {
	if (item.source === "edge") {
		// The window that holds the whole group: its events may be days old.
		return runtimeEventsHref("waf", { app: item.app, category: item.attack === "deception" ? "decoy" : "", path: firstSegment(item.route), window: windowCovering(item.firstSeen, now) });
	}
	return `${RASP_DECISIONS_PATH}?group=${encodeURIComponent(item.key)}`;
}
