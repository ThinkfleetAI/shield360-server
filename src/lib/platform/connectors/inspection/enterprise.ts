import type { InspectionAdapterFactory } from "./registry";

/**
 * Neutral extension hook for inspection adapters beyond the ones that ship.
 *
 * A build with private vendor adapters replaces this file; the registry calls
 * it without knowing whether anything is behind it. CE returns none.
 */
export function getExternalInspectionAdapters(): InspectionAdapterFactory[] {
	return [];
}
