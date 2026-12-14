/**
 * @jest-environment node
 *
 * SHIELD: browser monitoring (RUM) — every read is browser-only, time-bounded,
 * capped at a week, LIMITed and parameterized.
 */
import { buildErrorGroupsQuery, buildHostsQuery, buildPagesQuery, buildPageVitalsQuery, buildSlowLoadsQuery, buildSlowRequestsQuery, buildViewsQuery, buildVitalsQuery, MAX_WINDOW_MS } from "@/lib/platform/browser-rum/sql";

const until = new Date("2026-11-09T12:00:00Z");
const w = { since: new Date(until.getTime() - 30 * 86_400_000), until };
const nasty = "x' OR 1=1 --";

describe("browser SQL", () => {
	const all = [
		buildViewsQuery(w, { service: nasty }),
		buildVitalsQuery(w, { service: nasty, path: "/a" }),
		buildPagesQuery(w, { service: nasty }),
		buildPageVitalsQuery(w, { service: nasty }),
		buildErrorGroupsQuery(w, { service: nasty, path: "/a" }),
		buildSlowLoadsQuery(w, { service: nasty, path: "/a" }),
		buildSlowRequestsQuery(w, { service: nasty, path: "/a" }),
		buildHostsQuery(w, { service: nasty }),
	];

	// SHIELD: websites by domain.
	it("groups pages and their vitals by domain, and lists traffic per domain", () => {
		expect(buildPagesQuery(w).sql).toContain("GROUP BY host, path");
		expect(buildPageVitalsQuery(w).sql).toContain("GROUP BY host, path");
		expect(buildPageVitalsQuery(w).sql).toContain("LEFT JOIN");
		const hosts = buildHostsQuery(w);
		expect(hosts.sql).toContain("GROUP BY host ORDER BY views DESC LIMIT 100");
		expect(hosts.sql).toContain("server.address");
	});

	it("binds a domain filter on spans, and on logs through their page views in the same window", () => {
		const host = "evil.example' OR 1=1 --";
		for (const q of [buildViewsQuery(w, { host }), buildPagesQuery(w, { host }), buildHostsQuery(w, { host })]) {
			expect(q.sql).not.toContain(host);
			expect(Object.values(q.params)).toContain(host);
		}
		for (const q of [buildVitalsQuery(w, { host }), buildPageVitalsQuery(w, { host }), buildErrorGroupsQuery(w, { host })]) {
			expect(q.sql).not.toContain(host);
			expect(Object.values(q.params)).toContain(host);
			expect(q.sql).toContain("LogAttributes['browser.page_view.id'] IN (SELECT SpanAttributes['browser.page_view.id'] FROM __TRACES__ WHERE Timestamp >=");
		}
	});

	it("filters to browser telemetry, binds every value and bounds time", () => {
		for (const q of all) {
			expect(q.sql).toContain("ResourceAttributes['shield360.source'] = 'browser'");
			expect(q.sql).not.toContain(nasty);
			expect(Object.values(q.params)).toContain(nasty);
			expect(q.sql).toMatch(/Timestamp(Time)? >=/);
		}
	});

	it("caps the window at a week", () => {
		const q = buildViewsQuery(w);
		const values = Object.values(q.params) as number[];
		expect(values[1] - values[0]).toBe(MAX_WINDOW_MS);
	});

	it("LIMITs grouped and listed reads", () => {
		for (const q of all.slice(1)) expect(q.sql).toMatch(/LIMIT \d+/);
	});
});
