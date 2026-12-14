// SHIELD: cloud metrics — what every cloud's reader does, and the shared
// plumbing: a JSON request to a fixed endpoint, a time budget, and keeping
// secrets out of every message that is stored or shown.

import type { CloudService } from "./catalog";
import type { Sample } from "./otlp";

export type Window = { start: number; end: number };

export type ReadResult = {
	samples: Sample[];
	/** Resources read per service. */
	resources: Record<string, number>;
	/** What could not be read, per service and region, already scrubbed. */
	errors: string[];
	/** The pull stopped at a limit (points, resources or time). */
	truncated: boolean;
};

export interface CloudReader {
	/** A cheap read that proves the credentials and permissions work. Returns what it saw. */
	test(): Promise<string>;
	/** Resources per selected service, for the estimate. Reads no data points. */
	discover(): Promise<{ counts: Record<string, number>; errors: string[] }>;
	/** Every selected service's metrics over the window. */
	read(window: Window): Promise<ReadResult>;
}

export type FetchJson = <T>(url: string, init: RequestInit) => Promise<T>;

export class CloudReadError extends Error {}

/** Takes every secret value out of a message before it is kept or shown. */
export function scrub(message: string, secrets: readonly string[]): string {
	let out = String(message ?? "");
	// The whole secret, and each long piece of it (a line of a PEM key, a JSON field), longest first.
	const pieces = secrets.flatMap((secret) => (secret ? [secret, ...secret.split(/[\s"',:{}]+|\\n/)] : [])).filter((p) => p.length >= 12);
	for (const piece of Array.from(new Set(pieces)).sort((a, b) => b.length - a.length)) out = out.split(piece).join("[redacted]");
	for (const secret of secrets) {
		if (secret && secret.length >= 6) out = out.split(secret).join("[redacted]");
	}
	// Bearer tokens and AWS signatures never belong in a message either.
	out = out.replace(/Bearer\s+[A-Za-z0-9._~+\/=-]+/g, "Bearer [redacted]").replace(/Signature=[0-9a-f]{16,}/g, "Signature=[redacted]");
	return out.slice(0, 300);
}

/** The reason a request failed, without the response body beyond its first words. */
export const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 240);

/** Stops a pull that has run out of time. */
export class Budget {
	constructor(
		readonly deadline: number,
		readonly maxPoints: number,
		private readonly now: () => number = Date.now
	) {}
	points = 0;
	get expired() {
		return this.now() > this.deadline;
	}
	get full() {
		return this.points >= this.maxPoints;
	}
	get done() {
		return this.expired || this.full;
	}
}

export const emptyResult = (): ReadResult => ({ samples: [], resources: {}, errors: [], truncated: false });

export const label = (service: CloudService, where: string) => `${service.id}${where ? ` (${where})` : ""}`;

/** Runs `work` over `items`, `width` at a time. */
export async function eachLimited<T>(items: readonly T[], width: number, work: (item: T) => Promise<void>): Promise<void> {
	let next = 0;
	const lanes = Array.from({ length: Math.min(width, items.length) }, async () => {
		while (next < items.length) {
			const item = items[next++];
			await work(item);
		}
	});
	await Promise.all(lanes);
}
