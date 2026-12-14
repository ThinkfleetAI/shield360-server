import { toCsv } from "@/lib/platform/collector/spend-export";
import type { SnapshotEntry } from "./model";

// Inventory lifecycle — "the inventory as of a day" for auditors: one row per
// asset in that day's snapshot. toCsv guards cells against formula injection.

export function snapshotCsv(day: string, entries: SnapshotEntry[]): string {
	const header = ["snapshot_day", "asset_key", "type", "name", "vendor", "lifecycle_state", "fingerprint"];
	return toCsv([header, ...entries.map((e) => [day, e.k, e.t, e.n, e.v, e.s, e.f])]);
}
