import { compareRelease, listReleaseApps, listReleases, liveReleaseReader, type ReleaseReader } from "./read";
import type { ReleaseMetric } from "./compare";

// SHIELD: release tracking — what the release.regression alert rule reads.
//
// For each application with at least two releases (the busiest first, at
// most MAX_APPS_PER_READING, or the one application the rule names), the
// newest release is compared with the one before it over the rule's window.
// Every metric that regressed beyond the rule's threshold, with enough
// samples on both sides, is one finding; the evaluator raises each finding
// once per application, release and metric.

export const MAX_APPS_PER_READING = 20;

export type RegressionParams = {
	percent: number;
	minCalls: number;
	windowHours: number;
	/** The metrics watched; ["*"] is all of them. */
	metrics: string[];
	/** One application by name; "" is every application. */
	app: string;
};

export type ReleaseRegression = {
	app: string;
	release: string;
	previousRelease: string;
	metric: ReleaseMetric;
	previous: number;
	current: number;
	percent: number | null;
	calls: number;
	previousCalls: number;
};

export async function findReleaseRegressions(
	tenantId: string,
	params: RegressionParams,
	now = new Date(),
	reader: ReleaseReader = liveReleaseReader
): Promise<ReleaseRegression[]> {
	const watched = params.metrics.includes("*") ? null : new Set(params.metrics);
	const apps = (await listReleaseApps(tenantId, now, reader))
		.filter((a) => a.releases >= 2 && (!params.app || a.app === params.app))
		.slice(0, MAX_APPS_PER_READING);
	const found: ReleaseRegression[] = [];
	for (const { app } of apps) {
		const releases = await listReleases(tenantId, app, now, reader);
		if (releases.length < 2) continue;
		const comparison = await compareRelease(
			tenantId,
			app,
			releases[0].release,
			{ hours: params.windowHours, thresholdPercent: params.percent, minCalls: params.minCalls },
			now,
			reader,
			releases
		);
		if (!comparison?.previous) continue;
		for (const delta of comparison.deltas) {
			if (!delta.regressed || (watched && !watched.has(delta.metric))) continue;
			found.push({
				app,
				release: comparison.current.release,
				previousRelease: comparison.previous.release,
				metric: delta.metric,
				previous: delta.previous ?? 0,
				current: delta.current ?? 0,
				percent: delta.percent,
				calls: comparison.current.calls,
				previousCalls: comparison.previous.calls,
			});
		}
	}
	return found;
}
