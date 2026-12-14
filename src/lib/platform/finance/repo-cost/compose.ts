import { repositoryKey, repositoryLabel } from "./repository";
import type { RepoCostReport, RepoCostRow, RepoProjects, SourceState } from "./shared";

// SHIELD: cost by repository — putting the parts together. Pure, so every
// rule here is tested without a database.
//
// Nothing is priced here. Each column splits a figure another page already
// shows, and whatever cannot be tied to a repository goes to the Unattributed
// row, so each column adds back up to that figure:
//
//   coding agents  the spend report's repository rows (seats shared out by
//                  usage, plus metered usage priced); Unattributed is the
//                  rest of its billed total (other AI tools, unassigned
//                  seats, charges)
//   runtime        the ledger's application usage, by the repository each
//                  app's spans name
//   compute        Costs → Compute per app, by the same mapping
//
// Rework (AI code) is time, not spend: shown per repository, never summed in.

export type SpendRepoRow = { repository: string; withSubscriptions: number; withoutSubscriptions: number };

export type RepoCostInput = {
	window: { start: Date; end: Date };
	zone: string;
	currency: string;
	/** Spend report: per repository, and its totals. Null when it could not be read. */
	spend: { rows: SpendRepoRow[]; billed: number; listPrice: number } | null;
	/** The ledger: its application usage per app, and its total. Null when it could not be read. */
	ledger: { total: number; estimated: number; applications: { app: string; amount: number }[] } | null;
	/** Compute cost per app, and the total. Null when it could not be read. */
	compute: { apps: { app: string; cost: number }[]; total: number; window: { start: string; end: string } } | null;
	/** app -> repository URL as spans carry it. Null when it could not be read. */
	appRepositories: Map<string, string> | null;
	appRepositoryHours: number;
	/** AI code rework per repository; "no_access" without ai_code.read; null when unreadable. */
	rework: { repos: { repoKey: string; hours: number; cost: number | null }[]; hours: number; cost: number | null; hourlyRate: number } | "no_access" | null;
	projects: RepoProjects;
	now?: Date;
};

const cents = (v: number) => Math.round(v * 100) / 100;
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const near = (a: number, b: number, slack: number) => Math.abs(a - b) <= slack;

function emptyRow(key: string): RepoCostRow {
	return {
		key,
		label: key ? repositoryLabel(key) : "",
		unattributed: !key,
		codingAgents: 0,
		codingAgentsListPrice: 0,
		runtime: 0,
		compute: 0,
		total: 0,
		rework: null,
		apps: [],
	};
}

export function composeRepoCosts(input: RepoCostInput): RepoCostReport {
	const rows = new Map<string, RepoCostRow>();
	const row = (key: string) => {
		let r = rows.get(key);
		if (!r) {
			r = emptyRow(key);
			rows.set(key, r);
		}
		return r;
	};

	// Which repository each app is built from.
	const repoOfApp = new Map<string, string>();
	for (const [app, url] of Array.from(input.appRepositories?.entries() ?? [])) {
		const key = repositoryKey(url);
		if (app && key) repoOfApp.set(app, key);
	}

	// Coding agents: the spend report's rows, merged by key.
	let codingAttributed = 0;
	let codingListAttributed = 0;
	for (const r of input.spend?.rows ?? []) {
		const key = repositoryKey(r.repository);
		if (!key) continue;
		const target = row(key);
		target.codingAgents += r.withSubscriptions;
		target.codingAgentsListPrice += r.withoutSubscriptions;
		codingAttributed += r.withSubscriptions;
		codingListAttributed += r.withoutSubscriptions;
	}

	// Runtime: the ledger's application usage, by the app's repository.
	for (const a of input.ledger?.applications ?? []) {
		const target = row(repoOfApp.get(a.app) ?? "");
		target.runtime += a.amount;
		if (target.key && !target.apps.includes(a.app)) target.apps.push(a.app);
	}

	// Compute: each app's cost, by the same mapping; the rest of the total is unattributed.
	let computeAttributed = 0;
	for (const a of input.compute?.apps ?? []) {
		const key = repoOfApp.get(a.app);
		if (!key) continue;
		const target = row(key);
		target.compute += a.cost;
		computeAttributed += a.cost;
		if (!target.apps.includes(a.app)) target.apps.push(a.app);
	}

	const unattributed = row("");
	if (input.spend) {
		unattributed.codingAgents += input.spend.billed - codingAttributed;
		unattributed.codingAgentsListPrice += input.spend.listPrice - codingListAttributed;
	}
	if (input.compute) unattributed.compute += input.compute.total - computeAttributed;

	// Rework: per repository, time value only.
	const rework = input.rework && input.rework !== "no_access" ? input.rework : null;
	if (rework) {
		for (const r of rework.repos) {
			const key = repositoryKey(r.repoKey) || r.repoKey;
			if (!key) continue;
			const target = row(key);
			const prev = target.rework ?? { hours: 0, cost: rework.hourlyRate > 0 ? 0 : null };
			target.rework = { hours: prev.hours + r.hours, cost: prev.cost === null || r.cost === null ? null : prev.cost + r.cost };
		}
		const attributedHours = sum(rework.repos.map((r) => r.hours));
		const restHours = Math.max(0, rework.hours - attributedHours);
		if (restHours > 0.005) {
			unattributed.rework = { hours: restHours, cost: rework.hourlyRate > 0 ? restHours * rework.hourlyRate : null };
		}
	}

	const list = Array.from(rows.values()).map((r) => {
		const out = {
			...r,
			codingAgents: cents(r.codingAgents),
			codingAgentsListPrice: cents(r.codingAgentsListPrice),
			runtime: cents(r.runtime),
			compute: cents(r.compute),
			rework: r.rework ? { hours: Math.round(r.rework.hours * 10) / 10, cost: r.rework.cost === null ? null : cents(r.rework.cost) } : null,
			apps: [...r.apps].sort(),
		};
		out.total = cents(out.codingAgents + out.runtime + out.compute);
		return out;
	});
	const named = list.filter((r) => !r.unattributed).sort((a, b) => b.total - a.total || (b.rework?.hours ?? 0) - (a.rework?.hours ?? 0) || a.key.localeCompare(b.key));
	const rest = list.find((r) => r.unattributed)!;
	const keepRest = rest.total !== 0 || rest.codingAgentsListPrice !== 0 || !!rest.rework;
	const ordered = keepRest ? [...named, rest] : named;

	const totals = {
		codingAgents: cents(sum(ordered.map((r) => r.codingAgents))),
		codingAgentsListPrice: cents(sum(ordered.map((r) => r.codingAgentsListPrice))),
		runtime: cents(sum(ordered.map((r) => r.runtime))),
		compute: cents(sum(ordered.map((r) => r.compute))),
		total: cents(sum(ordered.map((r) => r.total))),
		reworkHours: rework ? Math.round(rework.hours * 10) / 10 : 0,
		reworkCost: rework && rework.cost !== null ? cents(rework.cost) : null,
	};
	const slack = Math.max(0.05, 0.005 * ordered.length);
	const applicationUsage = input.ledger ? cents(sum(input.ledger.applications.map((a) => a.amount))) : null;
	const state = (value: unknown): SourceState => (value ? "available" : "unavailable");

	return {
		window: { start: input.window.start.toISOString(), end: input.window.end.toISOString(), zone: input.zone },
		currency: input.currency,
		rows: ordered,
		totals,
		sources: {
			codingAgents: state(input.spend),
			runtime: state(input.ledger),
			compute: state(input.compute),
			rework: input.rework === "no_access" ? "no_access" : state(input.rework),
			appRepositories: state(input.appRepositories),
		},
		computeWindow: input.compute ? input.compute.window : null,
		appRepositoryHours: input.appRepositoryHours,
		reworkNeedsRate: !!rework && rework.hourlyRate <= 0,
		reconcile: {
			ledgerTotal: input.ledger ? cents(input.ledger.total) : null,
			ledgerEstimated: input.ledger ? cents(input.ledger.estimated) : null,
			spendReportBilled: input.spend ? cents(input.spend.billed) : null,
			applicationUsage,
			computeTotal: input.compute ? cents(input.compute.total) : null,
			checks: {
				codingAgents: !input.spend || near(totals.codingAgents, input.spend.billed, slack),
				runtime: applicationUsage === null || near(totals.runtime, applicationUsage, slack),
				compute: !input.compute || near(totals.compute, input.compute.total, slack),
			},
		},
		projects: input.projects,
		generatedAt: (input.now ?? new Date()).toISOString(),
	};
}
