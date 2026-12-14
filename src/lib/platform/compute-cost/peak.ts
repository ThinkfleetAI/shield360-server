// SHIELD: compute cost — "What runs at the peak": for a workload whose memory
// spikes, the requests that were running in its highest-memory minutes,
// against what is usual for the same pods. A request that makes up a far
// larger share at the peak than usual is the likely reason the pods are
// sized for the peak. Types, body parsing and the comparison: pure, safe in
// the browser.

import { MAX_PEAK_PODS } from "./shared";

export type PeakReading = { pod: string; at: string; memoryBytes: number };

export type PeakSuspect = {
	app: string;
	/** Method and route template, or the span's name. */
	request: string;
	/** Requests in flight across the peak minutes. */
	atPeak: number;
	/** Share of the requests in flight at the peaks (0..1). */
	peakShare: number;
	/** Share of the same pods' requests over the window (0..1); 0 when it ran only at the peaks. */
	usualShare: number;
	/** peakShare / usualShare; null when it ran only at the peaks. */
	lift: number | null;
};

export type PeakReport = {
	peaks: PeakReading[];
	/** The largest median memory among the pods. */
	typicalBytes: number | null;
	suspects: PeakSuspect[];
	/** No request was traced from these pods, so nothing can be named. */
	noTraces: boolean;
};

/** A share at the peak this many times the usual one is worth naming. */
export const SUSPECT_LIFT = 2;
const MAX_SUSPECTS = 10;

/** Kubernetes object names: lower case, digits, '-' and '.', at most 253. */
const POD_NAME = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;

/** The pods to look at from a request body, or null when it names none or any that is not a pod name. */
export function podsOf(body: unknown): string[] | null {
	const pods = (body as { pods?: unknown } | null)?.pods;
	if (!Array.isArray(pods) || !pods.length || pods.length > MAX_PEAK_PODS) return null;
	const out: string[] = [];
	for (const pod of pods) {
		if (typeof pod !== "string" || !POD_NAME.test(pod)) return null;
		if (!out.includes(pod)) out.push(pod);
	}
	return out;
}

type Count = { key: string; requests: number };

const splitKey = (key: string) => {
	const tab = key.indexOf("\t");
	return tab < 0 ? { app: "", request: key } : { app: key.slice(0, tab), request: key.slice(tab + 1) };
};

/**
 * The requests that stand out at the peaks: those whose share there is at
 * least SUSPECT_LIFT times their usual one, or that ran only at the peaks,
 * largest lift first. When none stands out, the most common at the peak.
 */
export function comparePeak(peaks: PeakReading[], medians: number[], atPeak: Count[], usual: Count[]): PeakReport {
	const peakTotal = atPeak.reduce((s, c) => s + c.requests, 0);
	const usualTotal = usual.reduce((s, c) => s + c.requests, 0);
	const usualBy = new Map(usual.map((c) => [c.key, c.requests]));
	const rows: PeakSuspect[] = atPeak.map((c) => {
		const peakShare = peakTotal > 0 ? c.requests / peakTotal : 0;
		const usualShare = usualTotal > 0 ? (usualBy.get(c.key) ?? 0) / usualTotal : 0;
		const { app, request } = splitKey(c.key);
		return {
			app,
			request,
			atPeak: c.requests,
			peakShare: Math.round(peakShare * 1000) / 1000,
			usualShare: Math.round(usualShare * 1000) / 1000,
			lift: usualShare > 0 ? Math.round((peakShare / usualShare) * 10) / 10 : null,
		};
	});
	const standsOut = rows.filter((r) => r.lift === null || r.lift >= SUSPECT_LIFT);
	const ranked = (standsOut.length ? standsOut : rows).sort(
		(a, b) => (b.lift ?? Infinity) - (a.lift ?? Infinity) || b.atPeak - a.atPeak || a.request.localeCompare(b.request)
	);
	return {
		peaks: [...peaks].sort((a, b) => b.memoryBytes - a.memoryBytes),
		typicalBytes: medians.length ? Math.max(...medians) : null,
		suspects: ranked.slice(0, MAX_SUSPECTS),
		noTraces: usualTotal === 0,
	};
}
