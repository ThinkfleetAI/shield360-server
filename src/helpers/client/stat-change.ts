import { isNil, round } from "lodash";

// SHIELD: how a stat card describes its change against the previous period.
// A bare "175%" read as a share of something; the change now carries a sign
// and says what it compares against, and a previous period of zero is "new"
// rather than a percentage of nothing.

export type StatChange =
	| { kind: "none" }
	| { kind: "same" }
	| { kind: "new" }
	| { kind: "change"; percent: number; direction: "up" | "down" };

export type StatChangeTone = "good" | "bad" | "neutral";

/** The change from `previous` to `current`, or `none` when there is no previous value. */
export function statChange(current: unknown, previous: unknown, digits = 1): StatChange {
	if (isNil(previous)) return { kind: "none" };
	const now = Number(current) || 0;
	const before = Number(previous) || 0;
	if (now === before) return { kind: "same" };
	if (before === 0) return { kind: "new" };
	const percent = round(((now - before) / Math.abs(before)) * 100, digits);
	if (percent === 0) return { kind: "same" };
	return { kind: "change", percent, direction: percent > 0 ? "up" : "down" };
}

/** Whether a change is good news, given whether a lower value is better. */
export function statChangeTone(change: StatChange, lowerIsBetter = false): StatChangeTone {
	if (change.kind !== "change") return "neutral";
	const up = change.direction === "up";
	return up !== lowerIsBetter ? "good" : "bad";
}

/** "+175%", "-3%" */
export function signedPercent(percent: number): string {
	return `${percent > 0 ? "+" : ""}${percent.toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
}
