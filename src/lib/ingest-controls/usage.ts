import type { IngestSignal } from "@/lib/ingest-controls/model";

// SHIELD: ingest caps — the usage meter's arithmetic. Pure and client-safe.
//
// For the current UTC month, per signal: what entered each day, what was
// kept, and what caps and sampling dropped; the month so far; a projection to
// the month's end at the daily rate since counting began this month (labeled
// so: a projection, not a bill); and the plan's included amount where the
// plan has one (spans; logs in GB, estimated from what was kept).

export type UsageRow = { day: string; signal: string; service: string; received: number; kept: number; capped: number; sampled: number; labelsDropped: number; bytes: number; cappedCeiling?: number };

export type SignalMeter = {
	signal: IngestSignal;
	/** One entry per day of the month so far, oldest first. */
	daily: { day: string; received: number; kept: number; capped: number; sampled: number }[];
	received: number;
	kept: number;
	capped: number;
	sampled: number;
	labelsDropped: number;
	/** SHIELD: four-pillar billing — dropped by the plan's abuse ceiling this month. */
	cappedCeiling: number;
	/** Kept bytes (logs), estimated. */
	bytes: number;
	/** The month's end at the rate so far; null before a full hour of counts. */
	projected: number | null;
	/** What the plan includes a month (spans: records; logs: GB); null when it has no allowance. */
	included: number | null;
	includedUnit: "records" | "gb" | null;
	/** Percent of the allowance used so far, and projected. */
	usedPercent: number | null;
	projectedPercent: number | null;
};

export type UsageMeterView = {
	month: string;
	days: string[];
	/** The first day counted this month (counting starts when telemetry first passes the entrance). */
	since: string | null;
	signals: SignalMeter[];
	services: { service: string; signal: IngestSignal; kept: number; received: number }[];
};

const SIGNALS: IngestSignal[] = ["spans", "logs", "metrics"];

export const monthOf = (now: Date) => `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
export const monthStart = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
export const daysInMonth = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();

export function monthDays(now: Date): string[] {
	const out: string[] = [];
	for (let d = 1; d <= now.getUTCDate(); d++) out.push(`${monthOf(now)}-${String(d).padStart(2, "0")}`);
	return out;
}

/** The month's end at the daily rate since `since` (or the month's start). */
export function projectMonthEnd(toDate: number, now: Date, since: Date | null): number | null {
	const start = Math.max(monthStart(now).getTime(), since ? since.getTime() : 0);
	const elapsed = now.getTime() - start;
	if (elapsed < 3_600_000) return null;
	const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
	const remaining = Math.max(0, end - now.getTime());
	return Math.round(toDate + (toDate / elapsed) * remaining);
}

const pct = (used: number, allowed: number | null) => (allowed && allowed > 0 ? Math.round((used / allowed) * 1000) / 10 : null);

export function buildUsageMeter(rows: readonly UsageRow[], now: Date, allowances: { spansPerMonth: number | null; logGbPerMonth: number | null } | null, topServices = 20): UsageMeterView {
	const days = monthDays(now);
	const inMonth = rows.filter((r) => r.day.startsWith(monthOf(now)));
	const firstDay = inMonth.reduce<string | null>((min, r) => (min === null || r.day < min ? r.day : min), null);
	const since = firstDay ? new Date(`${firstDay}T00:00:00.000Z`) : null;
	const signals = SIGNALS.map((signal): SignalMeter => {
		const own = inMonth.filter((r) => r.signal === signal);
		const byDay = new Map<string, { received: number; kept: number; capped: number; sampled: number }>();
		let labelsDropped = 0;
		let bytes = 0;
		let cappedCeiling = 0;
		for (const r of own) {
			const d = byDay.get(r.day) ?? { received: 0, kept: 0, capped: 0, sampled: 0 };
			d.received += r.received;
			d.kept += r.kept;
			d.capped += r.capped;
			d.sampled += r.sampled;
			byDay.set(r.day, d);
			labelsDropped += r.labelsDropped;
			bytes += r.bytes;
			cappedCeiling += r.cappedCeiling ?? 0;
		}
		const daily = days.map((day) => ({ day, ...(byDay.get(day) ?? { received: 0, kept: 0, capped: 0, sampled: 0 }) }));
		const sum = (k: "received" | "kept" | "capped" | "sampled") => daily.reduce((s, d) => s + d[k], 0);
		const kept = sum("kept");
		const included = signal === "spans" ? (allowances?.spansPerMonth ?? null) : signal === "logs" ? (allowances?.logGbPerMonth ?? null) : null;
		const includedUnit = included === null ? null : signal === "logs" ? "gb" : "records";
		const usedMeasure = signal === "logs" ? bytes / 1e9 : kept;
		const projectedRaw = projectMonthEnd(signal === "logs" ? bytes : kept, now, since);
		const projectedMeasure = projectedRaw === null ? null : signal === "logs" ? projectedRaw / 1e9 : projectedRaw;
		return {
			signal,
			daily,
			received: sum("received"),
			kept,
			capped: sum("capped"),
			sampled: sum("sampled"),
			labelsDropped,
			cappedCeiling,
			bytes,
			projected: projectMonthEnd(kept, now, since),
			included,
			includedUnit,
			usedPercent: pct(usedMeasure, included),
			projectedPercent: projectedMeasure === null ? null : pct(projectedMeasure, included),
		};
	});
	const byService = new Map<string, { service: string; signal: IngestSignal; kept: number; received: number }>();
	for (const r of inMonth) {
		if (!(SIGNALS as string[]).includes(r.signal)) continue;
		const key = `${r.signal}|${r.service}`;
		const s = byService.get(key) ?? { service: r.service, signal: r.signal as IngestSignal, kept: 0, received: 0 };
		s.kept += r.kept;
		s.received += r.received;
		byService.set(key, s);
	}
	const services = Array.from(byService.values())
		.sort((a, b) => b.kept - a.kept)
		.slice(0, topServices);
	return { month: monthOf(now), days, since: firstDay, signals, services };
}
