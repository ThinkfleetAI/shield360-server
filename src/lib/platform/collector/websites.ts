import { Window, ch, num, readCollector } from "@/lib/platform/collector/queries";
import { Subject, subjectWhere } from "@/lib/platform/collector/subject";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";

// The web, as the collectors saw it.
//
// Two sources, measuring different things, and kept apart on screen for that
// reason:
//
//   - Time on AI services comes from the focused browser's connections, and
//     is measured in hours. Only known AI services are timed (see
//     cli/internal/collector/activity/sites.go).
//   - Sites visited come from browser history, under the browsing policy, and
//     are counted in visits. History says a page was opened, not for how long.
//
// Adding them together would present a visit count as time, so they are not.

export type WebsiteService = { service: string; hours: number; machines: number; people: number };

export type WebsiteDomain = {
	domain: string;
	visits: number;
	machines: number;
	people: number;
	lastVisit: string | null;
};

export type WebsitePerson = { userName: string; serviceHours: number; visits: number; domains: number };

export type Websites = {
	totals: { serviceHours: number; visits: number; domains: number };
	services: WebsiteService[];
	domains: WebsiteDomain[];
	browsers: { browser: string; visits: number }[];
	people: WebsitePerson[];
	/**
	 * Whether any collector in the window reported browsing collection turned
	 * on. With it off everywhere, an empty sites list is policy, not quiet.
	 */
	browsingCollected: boolean;
};

const TOP_SERVICES = 20;
const TOP_DOMAINS = 50;
const TOP_PEOPLE = 50;

export async function getVisibilityWebsites(
	window: Window,
	tenantId: string,
	subject: Subject = {}
): Promise<Websites> {
	const scope = `${tenantPredicate(tenantId)} ${subjectWhere(subject)}`;
	const range = (column: string) =>
		`${scope} AND ${column} >= ${ch(window.start)} AND ${column} <= ${ch(window.end)}`;
	// History at the "domains" level already holds only scheme://host; at "full"
	// it holds the page. Either way the site is the host, without its www.
	// Entries with no host — local files, the browser's own pages — are not
	// sites, and are left out of every count so the totals match the list.
	const domain = "domainWithoutWWW(url)";

	const [services, domains, browsers, servicePeople, visitPeople, totals, policy] =
		await Promise.all([
			readCollector<Record<string, unknown>>(
				`SELECT service, sum(seconds) / 3600 AS hours,
				        uniqExact(collector_id) AS machines,
				        uniqExactIf(user_name, user_name != '') AS people
				 FROM ${COLLECTOR_TABLES.siteActivity} FINAL
				 WHERE ${range("timestamp")} AND service != ''
				 GROUP BY service ORDER BY hours DESC LIMIT ${TOP_SERVICES}`,
				tenantId
			),
			readCollector<Record<string, unknown>>(
				`SELECT ${domain} AS domain, sum(visits) AS visits,
				        uniqExact(collector_id) AS machines,
				        uniqExactIf(user_name, user_name != '') AS people,
				        max(visited_at) AS last_visit
				 FROM ${COLLECTOR_TABLES.browsingVisits} FINAL
				 WHERE ${range("visited_at")} AND domain != ''
				 GROUP BY domain ORDER BY visits DESC LIMIT ${TOP_DOMAINS}`,
				tenantId
			),
			readCollector<Record<string, unknown>>(
				`SELECT browser, sum(visits) AS visits
				 FROM ${COLLECTOR_TABLES.browsingVisits} FINAL
				 WHERE ${range("visited_at")} AND browser != '' AND ${domain} != ''
				 GROUP BY browser ORDER BY visits DESC`,
				tenantId
			),
			readCollector<Record<string, unknown>>(
				`SELECT user_name, sum(seconds) / 3600 AS hours
				 FROM ${COLLECTOR_TABLES.siteActivity} FINAL
				 WHERE ${range("timestamp")} AND user_name != ''
				 GROUP BY user_name ORDER BY hours DESC LIMIT ${TOP_PEOPLE}`,
				tenantId
			),
			readCollector<Record<string, unknown>>(
				`SELECT user_name, sum(visits) AS visits, uniqExact(${domain}) AS domains
				 FROM ${COLLECTOR_TABLES.browsingVisits} FINAL
				 WHERE ${range("visited_at")} AND user_name != '' AND ${domain} != ''
				 GROUP BY user_name ORDER BY visits DESC LIMIT ${TOP_PEOPLE}`,
				tenantId
			),
			readCollector<Record<string, unknown>>(
				`SELECT
					(SELECT sum(seconds) / 3600 FROM ${COLLECTOR_TABLES.siteActivity} FINAL
					 WHERE ${range("timestamp")}) AS service_hours,
					(SELECT sum(visits) FROM ${COLLECTOR_TABLES.browsingVisits} FINAL
					 WHERE ${range("visited_at")} AND ${domain} != '') AS visits,
					(SELECT uniqExact(${domain}) FROM ${COLLECTOR_TABLES.browsingVisits} FINAL
					 WHERE ${range("visited_at")} AND ${domain} != '') AS domains`,
				tenantId
			),
			readCollector<Record<string, unknown>>(
				`SELECT countIf(browsing_level != 'off' AND browsing_level != '') AS collecting
				 FROM ${COLLECTOR_TABLES.heartbeats}
				 WHERE ${range("timestamp")}`,
				tenantId
			),
		]);

	// One row per person, from either source: someone may have AI-service time
	// and no history (browsing off), or the other way round.
	const people = new Map<string, WebsitePerson>();
	const personFor = (userName: string) => {
		const existing = people.get(userName);
		if (existing) return existing;
		const created = { userName, serviceHours: 0, visits: 0, domains: 0 };
		people.set(userName, created);
		return created;
	};
	for (const row of servicePeople) personFor(String(row.user_name)).serviceHours = num(row.hours);
	for (const row of visitPeople) {
		const person = personFor(String(row.user_name));
		person.visits = num(row.visits);
		person.domains = num(row.domains);
	}

	const total = totals[0] || {};
	return {
		totals: {
			serviceHours: num(total.service_hours),
			visits: num(total.visits),
			domains: num(total.domains),
		},
		services: services.map((r) => ({
			service: String(r.service ?? ""),
			hours: num(r.hours),
			machines: num(r.machines),
			people: num(r.people),
		})),
		domains: domains.map((r) => ({
			domain: String(r.domain ?? ""),
			visits: num(r.visits),
			machines: num(r.machines),
			people: num(r.people),
			lastVisit: r.last_visit ? String(r.last_visit) : null,
		})),
		browsers: browsers.map((r) => ({ browser: String(r.browser ?? ""), visits: num(r.visits) })),
		people: Array.from(people.values())
			.sort((a, b) => b.serviceHours - a.serviceHours || b.visits - a.visits)
			.slice(0, TOP_PEOPLE),
		browsingCollected: num(policy[0]?.collecting) > 0,
	};
}
