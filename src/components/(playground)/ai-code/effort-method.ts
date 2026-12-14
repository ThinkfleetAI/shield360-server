import getMessage from "@/constants/messages";

// SHIELD: how the AI code page words its rework effort and money. Pure, so the
// wording for none, some and all measured is tested without the page.

/**
 * How the effort figure was arrived at: measured where the collector saw the
 * author, estimated at minutes per line for the rest. When every fixed line
 * was measured there is no rest to estimate.
 */
export function effortMethod(measuredShare: number | null, measuredHours: number, minutesPerLine: number): string {
	const m = getMessage();
	if (measuredShare === null || !(measuredShare > 0)) return m.AI_CODE_EFFORT_NONE_MEASURED(minutesPerLine);
	const pct = Math.round(measuredShare * 100);
	if (pct >= 100) return m.AI_CODE_EFFORT_ALL_MEASURED;
	return m.AI_CODE_EFFORT_MEASURED(`${Math.max(1, pct)}%`, measuredHours.toFixed(1), minutesPerLine);
}

/** An hourly rate as money: "$95", "$87.50". */
export function hourlyRate(rate: number, currency = "USD"): string {
	const whole = Number.isInteger(rate);
	return rate.toLocaleString("en-US", { style: "currency", currency, minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 });
}
