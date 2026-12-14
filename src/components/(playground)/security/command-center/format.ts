// SHIELD: Security command center — times as people read them on a live
// screen: "2 min. ago", "in 45 min.". Intl does the wording; no strings here.

const relative = new Intl.RelativeTimeFormat("en-US", { numeric: "auto", style: "short" });
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
	["day", 86_400_000],
	["hour", 3_600_000],
	["minute", 60_000],
	["second", 1000],
];

/** `iso` relative to `now`; `future`: a time ahead (an expiry). "" when there is none. */
export function ago(iso: string | null | undefined, now: number, future = false): string {
	if (!iso) return "";
	const t = Date.parse(iso);
	if (Number.isNaN(t)) return "";
	const diff = t - now;
	const abs = Math.abs(diff);
	for (const [unit, ms] of UNITS) {
		if (abs >= ms || unit === "second") {
			const value = Math.round(diff / ms);
			return relative.format(future ? Math.max(0, value) : Math.min(0, value), unit);
		}
	}
	return "";
}

export const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
export const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
