import {
	AI_APPS,
	NO_ADDITIONS,
	AI_BUILT_IN_APP_NAMES,
	isBuiltInAiAppName,
	overriddenAppClass,
	type CatalogAdditions,
	isBrowserProcess,
	normalizeVendor,
	vendorForApp,
	vendorForService,
	vendorForTool,
} from "@/lib/platform/collector/ai-catalog";
import { subscriptionsMatching, type Coverage, type TenantSubscription, type UsageRow } from "@/lib/platform/collector/cost";
import { quote } from "@/lib/platform/collector/drilldown";
import { readCollector, Window } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { keyHintToken, parseKeyPrints } from "@/lib/platform/spend/key-hints";

// Shadow AI: AI in use that nobody is tracking or paying for centrally.
//
// Decided per vendor and per person. Use is sanctioned when the person holds
// a seat on a subscription from the same vendor; anything else is shadow. The
// evidence comes from four places, because each misses what the others see:
//
//   plan      a coding tool reported a paid plan no tracked seat covers —
//             typically a personal subscription
//   api-key   usage billed per token; real spend, on a key that may or may
//             not be the company's, so it is marked for review, not shadow
//   web       time on an AI website
//   app       time in an AI desktop application
//   network   a non-browser process talking to an AI provider directly —
//             a script, an app or an agent — with the key it used, if seen
//
// Browser traffic to a provider is not listed as network evidence: the same
// visit is already on the web list, and counting it twice would inflate it.
//
// SHIELD: an application with AI built in (Notion, Slack, Word — the
// catalogue's AI_BUILT_IN_APPS or a reviewer's "AI built in" decision) is
// never shadow AI for being installed or for time spent in it: that is not AI
// use. It appears only on evidence of AI use — its process reaching an AI
// provider (network). Installed software is never read here.

export type ShadowKind = "plan" | "api-key" | "web" | "app" | "network";

export type ShadowItem = {
	kind: ShadowKind;
	/** The tool, service, app or process, as a person would recognise it. */
	name: string;
	vendor: string;
	/** Plan the tool reported, for plan and api-key items. */
	plan?: string;
	/**
	 * SHIELD: for plan items, the tracked subscription that pays for this tool
	 * and plan when the person holds a seat on it. Set when such a subscription
	 * is on record and the people listed hold no seat; absent when there is none.
	 */
	subscription?: string;
	/** "shadow" when no seat covers it; "review" for per-token spend. */
	status: "shadow" | "review" | "sanctioned";
	/** People using it without a seat from this vendor. */
	people: string[];
	/** People using it who hold a seat, listed so sanctioned use is visible too. */
	coveredPeople: string[];
	machines: string[];
	responses: number;
	tokens: number;
	/** Usage at list API rates, where there is usage to price. */
	value: number;
	seconds: number;
	samples: number;
	/** SHIELD: visits to a website the environment approved into its AI catalogue (timed sites carry seconds instead). */
	visits?: number;
	/** Hint fingerprint tokens of the API keys seen, never any of their characters. */
	keys: string[];
	firstSeen: string;
	lastSeen: string;
};

export type ShadowReport = {
	items: ShadowItem[];
	summary: {
		/** Distinct shadow items. */
		tools: number;
		people: number;
		machines: number;
		/** Usage value of shadow plan use, at API rates. */
		value: number;
		/** Per-token spend flagged for review. */
		reviewValue: number;
		keys: number;
	};
};

/** One usage group, already priced and classified by the spend report. */
export type PricedUsage = {
	row: UsageRow;
	label: string;
	responses: number;
	tokens: number;
	coverage: Coverage;
	apiEquivalent: number;
};

type Scope = { userName?: string; hostName?: string };

const num = (value: unknown) => {
	const n = Number(value);
	return Number.isFinite(n) ? n : 0;
};

function ch(date: Date) {
	return `parseDateTimeBestEffort('${date.toISOString().slice(0, 19).replace("T", " ")}')`;
}

function scopeWhere(scope: Scope): string {
	const parts: string[] = [];
	if (scope.userName) parts.push(`AND user_name = ${quote(scope.userName)}`);
	if (scope.hostName) parts.push(`AND host_name = ${quote(scope.hostName)}`);
	return parts.join(" ");
}

/** Vendors each person holds a seat with, keyed by lower-cased name. */
/**
 * Providers whose API hostnames resolve to addresses shared with the rest of
 * their services. The collector attributes a connection by resolved address,
 * so for these a match says only "talked to Google", which every app that
 * checks for updates or loads a font does. Traffic to them counts as AI
 * evidence only when an API key for the vendor was also in the process's
 * environment; otherwise a helper process of some unrelated app would be
 * reported as a Gemini API client.
 */
const SHARED_ADDRESS_PROVIDERS = new Set(["google"]);

/** The vendor a network observation is evidence of, or null when the address alone proves nothing. */
export function attributableProvider(provider: string, hasKey: boolean): string | null {
	const vendor = normalizeVendor(provider);
	if (!vendor) return null;
	if (SHARED_ADDRESS_PROVIDERS.has(vendor) && !hasKey) return null;
	return vendor;
}

export function seatVendors(subscriptions: TenantSubscription[]): Map<string, Set<string>> {
	const byUser = new Map<string, Set<string>>();
	for (const subscription of subscriptions) {
		const vendor = normalizeVendor(subscription.vendor);
		for (const user of Array.from(subscription.seatUsers)) {
			const vendors = byUser.get(user) ?? new Set<string>();
			vendors.add(vendor);
			byUser.set(user, vendors);
		}
	}
	return byUser;
}

/** The keys in the collector's fingerprint list, as hint fingerprint tokens (never characters). */
function keyHints(raw: unknown): string[] {
	return parseKeyPrints(raw).map((fp) => (fp.variable ? `${keyHintToken(fp.hintHash)} (${fp.variable})` : keyHintToken(fp.hintHash)));
}

type Evidence = {
	kind: ShadowKind;
	name: string;
	vendor: string;
	plan?: string;
	user: string;
	host: string;
	responses?: number;
	tokens?: number;
	value?: number;
	seconds?: number;
	samples?: number;
	visits?: number;
	keys?: string[];
	first?: string;
	last?: string;
	/** Per-token usage is spend to review whoever holds a seat. */
	review?: boolean;
	/** Plan usage the cost model already found no tracked seat for. */
	untracked?: boolean;
	/** SHIELD: the subscription on record for this tool and plan, when the person holds no seat on it. */
	subscription?: string;
};

export async function getShadowAI(
	window: Window,
	tenantId: string,
	scope: Scope,
	subscriptions: TenantSubscription[],
	/** Usage grouped by machine, priced — the host is the group label. */
	usageByMachine: PricedUsage[],
	// SHIELD: the environment's approved additions to the AI catalogue.
	additions: CatalogAdditions = NO_ADDITIONS
): Promise<ShadowReport> {
	const where = scopeWhere(scope);
	const inWindow = (column: string) =>
		`${column} >= ${ch(window.start)} AND ${column} <= ${ch(window.end)}`;
	// SHIELD: AI tools only, as this environment classifies them: its
	// reviewers' decision overrides the catalogue (Grammarly made an AI tool is
	// read; ChatGPT made AI built in or not AI is not).
	const appClass = (name: string) => overriddenAppClass(name, additions) ?? (isBuiltInAiAppName(name) ? "ai_built_in" : "ai_tool");
	const appNames = Array.from(new Set([...Object.keys(AI_APPS), ...Object.keys(additions.apps), ...Object.keys(AI_BUILT_IN_APP_NAMES)]))
		.filter((name) => appClass(name) === "ai_tool")
		.map(quote)
		.join(", ");
	const approvedDomains = Object.keys(additions.domains);

	const [web, apps, network, visited] = await Promise.all([
		readCollector<Record<string, unknown>>(
			`
			SELECT service AS name, user_name, host_name,
				sum(seconds) AS seconds, min(timestamp) AS first, max(timestamp) AS last
			FROM ${COLLECTOR_TABLES.siteActivity} FINAL
			WHERE ${tenantPredicate(tenantId)} AND ${inWindow("timestamp")} AND service != '' ${where}
			GROUP BY name, user_name, host_name`,
			tenantId
		),
		readCollector<Record<string, unknown>>(
			`
			SELECT app_name AS name, user_name, host_name,
				sum(seconds) AS seconds, min(timestamp) AS first, max(timestamp) AS last
			FROM ${COLLECTOR_TABLES.appActivity} FINAL
			WHERE ${tenantPredicate(tenantId)} AND ${inWindow("timestamp")}
				AND app_name IN (${appNames}) ${where}
			GROUP BY name, user_name, host_name`,
			tenantId
		),
		readCollector<Record<string, unknown>>(
			`
			SELECT provider, process, user_name, host_name,
				sum(samples) AS samples, min(first_seen) AS first, max(last_seen) AS last,
				groupUniqArray(key_fingerprints) AS keys
			FROM ${COLLECTOR_TABLES.networkObservations} FINAL
			WHERE ${tenantPredicate(tenantId)}
				AND last_seen >= ${ch(window.start)} AND first_seen <= ${ch(window.end)}
				AND provider != '' ${where}
			GROUP BY provider, process, user_name, host_name`,
			tenantId
		),
		// SHIELD: approved websites the collector does not time: their visits, from browsing history.
		approvedDomains.length
			? readCollector<Record<string, unknown>>(
					`
			SELECT domainWithoutWWW(url) AS name, user_name, host_name,
				sum(visits) AS visits, min(visited_at) AS first, max(visited_at) AS last
			FROM ${COLLECTOR_TABLES.browsingVisits} FINAL
			WHERE ${tenantPredicate(tenantId)} AND ${inWindow("visited_at")}
				AND domainWithoutWWW(url) IN (${approvedDomains.map(quote).join(", ")}) ${where}
			GROUP BY name, user_name, host_name`,
					tenantId
				)
			: Promise.resolve([] as Record<string, unknown>[]),
	]);

	const evidence: Evidence[] = [];

	for (const group of usageByMachine) {
		if (group.coverage === "subscription") continue;
		const tool = String(group.row.tool ?? "");
		const untracked = group.coverage === "untracked";
		evidence.push({
			kind: group.coverage === "metered" ? "api-key" : "plan",
			name: tool,
			vendor: vendorForTool(tool),
			plan: String(group.row.plan ?? "") || undefined,
			user: String(group.row.user_name ?? ""),
			host: group.label,
			responses: group.responses,
			tokens: group.tokens,
			value: group.apiEquivalent,
			first: String(group.row.first_seen ?? ""),
			last: String(group.row.last_seen ?? ""),
			review: group.coverage === "metered",
			untracked,
			subscription: untracked ? subscriptionsMatching(group.row, subscriptions)[0]?.name : undefined,
		});
	}
	for (const row of web) {
		const name = String(row.name ?? "");
		evidence.push({
			kind: "web",
			name,
			vendor: vendorForService(name),
			user: String(row.user_name ?? ""),
			host: String(row.host_name ?? ""),
			seconds: num(row.seconds),
			first: String(row.first ?? ""),
			last: String(row.last ?? ""),
		});
	}
	for (const row of visited) {
		const name = String(row.name ?? "");
		evidence.push({
			kind: "web",
			name,
			vendor: additions.domains[name]?.vendor || normalizeVendor(name),
			user: String(row.user_name ?? ""),
			host: String(row.host_name ?? ""),
			visits: num(row.visits),
			first: String(row.first ?? ""),
			last: String(row.last ?? ""),
		});
	}
	for (const row of apps) {
		const name = String(row.name ?? "");
		evidence.push({
			kind: "app",
			name,
			vendor: additions.apps[name] ?? vendorForApp(name),
			user: String(row.user_name ?? ""),
			host: String(row.host_name ?? ""),
			seconds: num(row.seconds),
			first: String(row.first ?? ""),
			last: String(row.last ?? ""),
		});
	}
	for (const row of network) {
		const process = String(row.process ?? "");
		if (isBrowserProcess(process)) continue;
		const keys = Array.isArray(row.keys) ? row.keys.flatMap((k) => keyHints(k)) : [];
		// A key list from an older collector shows no tokens but still means a key was in use.
		const hasKey = keys.length > 0 || (Array.isArray(row.keys) && row.keys.some((k) => typeof k === "string" && k !== "" && k !== "[]"));
		const provider = attributableProvider(String(row.provider ?? ""), hasKey);
		if (!provider) continue;
		evidence.push({
			kind: "network",
			name: process || "unknown process",
			vendor: provider,
			user: String(row.user_name ?? ""),
			host: String(row.host_name ?? ""),
			samples: num(row.samples),
			keys,
			first: String(row.first ?? ""),
			last: String(row.last ?? ""),
			// A key in the environment means per-token spend, seat or not.
			review: hasKey,
		});
	}

	const vendorsByUser = seatVendors(subscriptions);
	const items = new Map<string, ShadowItem & { _people: Set<string>; _covered: Set<string>; _machines: Set<string>; _keys: Set<string> }>();

	for (const e of evidence) {
		const key = `${e.kind}|${e.name}|${e.vendor}|${e.plan ?? ""}`;
		const item =
			items.get(key) ??
			{
				kind: e.kind,
				name: e.name,
				vendor: e.vendor,
				plan: e.plan,
				subscription: e.subscription,
				status: "sanctioned" as ShadowItem["status"],
				people: [],
				coveredPeople: [],
				machines: [],
				responses: 0,
				tokens: 0,
				value: 0,
				seconds: 0,
				samples: 0,
				keys: [],
				firstSeen: e.first ?? "",
				lastSeen: e.last ?? "",
				_people: new Set<string>(),
				_covered: new Set<string>(),
				_machines: new Set<string>(),
				_keys: new Set<string>(),
			};

		const holdsSeat = vendorsByUser.get(e.user.toLowerCase())?.has(e.vendor) ?? false;
		// Untracked plan use is shadow by definition: the cost model already
		// found no seat matching the tool and plan, even if the person holds
		// another plan from the same vendor.
		const sanctioned = holdsSeat && !e.untracked;
		if (e.user) (sanctioned ? item._covered : item._people).add(e.user);
		if (!item.subscription && e.subscription) item.subscription = e.subscription;
		if (e.host) item._machines.add(e.host);
		for (const k of e.keys ?? []) item._keys.add(k);

		if (e.review) item.status = "review";
		else if (!sanctioned && item.status === "sanctioned") item.status = "shadow";

		item.responses += e.responses ?? 0;
		item.tokens += e.tokens ?? 0;
		item.value += e.value ?? 0;
		item.seconds += e.seconds ?? 0;
		item.samples += e.samples ?? 0;
		if (e.visits !== undefined) item.visits = (item.visits ?? 0) + e.visits;
		if (e.first && (!item.firstSeen || e.first < item.firstSeen)) item.firstSeen = e.first;
		if (e.last && e.last > item.lastSeen) item.lastSeen = e.last;
		items.set(key, item);
	}

	const statusRank = { shadow: 0, review: 1, sanctioned: 2 } as const;
	const result: ShadowItem[] = Array.from(items.values())
		.map(({ _people, _covered, _machines, _keys, ...item }) => ({
			...item,
			people: Array.from(_people).sort(),
			coveredPeople: Array.from(_covered).sort(),
			machines: Array.from(_machines).sort(),
			keys: Array.from(_keys),
		}))
		.sort(
			(a, b) =>
				statusRank[a.status] - statusRank[b.status] ||
				b.value - a.value ||
				b.seconds - a.seconds ||
				b.samples - a.samples
		);

	const flagged = result.filter((item) => item.status !== "sanctioned");
	const shadow = result.filter((item) => item.status === "shadow");
	return {
		items: result,
		summary: {
			tools: shadow.length,
			people: new Set(flagged.flatMap((item) => item.people)).size,
			machines: new Set(flagged.flatMap((item) => item.machines)).size,
			value: shadow.reduce((sum, item) => sum + item.value, 0),
			reviewValue: result
				.filter((item) => item.status === "review")
				.reduce((sum, item) => sum + item.value, 0),
			keys: new Set(result.flatMap((item) => item.keys)).size,
		},
	};
}
