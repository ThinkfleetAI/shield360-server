import { readAiCost, scopedAiCost } from "@/lib/platform/spend/ai-cost";
import {
	UsageRow,
	loadSubscriptions,
	priceGroup,
	reportsSubscription,
	subscriptionFor,
	withLongContextOfRecord,
} from "@/lib/platform/collector/cost";
import { quote } from "@/lib/platform/collector/drilldown";
import { loadModelPrices } from "@/lib/platform/collector/pricing";
import { readCollector, Window } from "@/lib/platform/collector/queries";
import {
	SpendReportBreakdown,
	SpendScope,
	getSpendReport,
} from "@/lib/platform/collector/spend-report";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { keyHintToken, parseKeyPrints } from "@/lib/platform/spend/key-hints";
export type Cell = string | number | null | undefined;
type Sheet = { name: string; rows: Cell[][] };

// The Costs report as CSV: the summary and breakdowns the screen shows, plus
// the raw records behind them, so a reader can check a figure or cut it a way
// the screen does not. One dataset per file, chosen by the caller.
//
// Raw datasets are capped. Excel stops at about a million rows; the summary
// says when a cap was hit rather than letting a truncated file pass for a
// complete one.

export const EXPORT_DATASETS = [
	"usage",
	"summary",
	"people",
	"machines",
	"projects",
	"models",
	"tools",
	"shadow",
	"output",
	"websites",
	"network",
] as const;

export type ExportDataset = (typeof EXPORT_DATASETS)[number];

/**
 * One CSV field. Quoted when it needs to be, and a leading = + - @ is
 * defused: names here are chosen by people and processes, and a spreadsheet
 * would otherwise run a project called `=HYPERLINK(...)` as a formula.
 */
export function csvField(cell: Cell): string {
	if (cell === null || cell === undefined) return "";
	if (typeof cell === "number") return Number.isFinite(cell) ? String(cell) : "";
	let text = cell;
	if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
	return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(rows: Cell[][]): string {
	// BOM, so Excel reads the file as UTF-8 rather than the local code page.
	return "\uFEFF" + rows.map((row) => row.map(csvField).join(",")).join("\r\n") + "\r\n";
}

const RAW_LIMIT = 100_000;

const num = (value: unknown) => {
	const n = Number(value);
	return Number.isFinite(n) ? n : 0;
};

const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;

function ch(date: Date) {
	return `parseDateTimeBestEffort('${date.toISOString().slice(0, 19).replace("T", " ")}')`;
}

function scopeWhere(scope: SpendScope): string {
	const parts: string[] = [];
	if (scope.userName) parts.push(`AND user_name = ${quote(scope.userName)}`);
	if (scope.hostName) parts.push(`AND host_name = ${quote(scope.hostName)}`);
	return parts.join(" ");
}

function breakdownSheet(name: string, label: string, breakdown: SpendReportBreakdown): Sheet {
	return {
		name,
		rows: [
			[
				label,
				"Requests",
				"Tokens",
				"Seat cost (USD)",
				"Charged per token (USD)",
				"With subscriptions (USD)",
				"Without subscriptions (USD)",
				"Savings (USD)",
				"Covered by seats, at API rates (USD)",
				"Untracked plan use, at API rates (USD)",
				"Unpriced requests",
			],
			...breakdown.rows.map((row) => [
				row.key || "unattributed",
				row.responses,
				row.tokens,
				round(row.seatCost),
				round(row.chargedCost),
				round(row.withSubscriptions),
				round(row.withoutSubscriptions),
				round(row.withoutSubscriptions - row.withSubscriptions),
				round(row.coveredValue),
				round(row.untrackedValue),
				row.unpricedResponses,
			]),
		],
	};
}

export async function buildSpendCsv(
	window: Window,
	tenantId: string,
	scope: SpendScope,
	dataset: ExportDataset,
	zone = "UTC"
): Promise<string> {
	const where = scopeWhere(scope);
	const inWindow = `timestamp >= ${ch(window.start)} AND timestamp <= ${ch(window.end)}`;

	const [report, prices, subscriptions, usage, web, network] = await Promise.all([
		getSpendReport(window, tenantId, scope, zone),
		loadModelPrices(tenantId),
		loadSubscriptions(tenantId),
		readCollector<UsageRow & Record<string, unknown>>(
			`
			SELECT timestamp, user_name, host_name, tool, model, project, repository,
				auth_type, plan, overage_enabled, input_tokens, output_tokens, cache_read_tokens,
				cache_write_tokens, cache_write_1h_tokens, reasoning_tokens, record_id
			FROM ${COLLECTOR_TABLES.usage} FINAL
			WHERE ${tenantPredicate(tenantId)} AND ${inWindow} ${where}
			ORDER BY timestamp
			LIMIT ${RAW_LIMIT + 1}`,
			tenantId
		),
		readCollector<Record<string, unknown>>(
			`
			SELECT timestamp, user_name, host_name, service, seconds, timezone
			FROM ${COLLECTOR_TABLES.siteActivity} FINAL
			WHERE ${tenantPredicate(tenantId)} AND ${inWindow} AND service != '' ${where}
			ORDER BY timestamp
			LIMIT ${RAW_LIMIT + 1}`,
			tenantId
		),
		readCollector<Record<string, unknown>>(
			`
			SELECT first_seen, last_seen, user_name, host_name, provider, process,
				process_path, os_user, samples, key_fingerprints
			FROM ${COLLECTOR_TABLES.networkObservations} FINAL
			WHERE ${tenantPredicate(tenantId)}
				AND last_seen >= ${ch(window.start)} AND first_seen <= ${ch(window.end)} ${where}
			ORDER BY first_seen
			LIMIT ${RAW_LIMIT + 1}`,
			tenantId
		),
	]);

	const capped = (rows: unknown[]) => rows.length > RAW_LIMIT;
	const t = report.totals;
	// SHIELD: the headline total; for a person or machine their seats, charges and metered usage (bills cannot be split so).
	const aiCost = scope.userName || scope.hostName ? scopedAiCost(t) : await readAiCost(tenantId, window, t).catch(() => null);
	const scopeText =
		[scope.userName && `person: ${scope.userName}`, scope.hostName && `machine: ${scope.hostName}`]
			.filter(Boolean)
			.join(", ") || "everyone, all machines";

	const summary: Cell[][] = [
		["Shield360 AI spend report", ""],
		["Window start (UTC)", report.window.start],
		["Window end (UTC)", report.window.end],
		["Scope", scopeText],
		["Currency", report.currency],
		["", ""],
		// SHIELD: the Costs headline first, so the export and the screen agree.
		...(aiCost
			? ([
					["Total AI spend (as Costs and Home show it)", round(aiCost.total, 2)],
					["  Subscriptions and charges", round(aiCost.subscriptions, 2)],
					["  API billed by vendors", aiCost.basis === "scoped" ? "not split by person or machine" : aiCost.apiBilled === null ? "not connected" : round(aiCost.apiBilled, 2)],
					["  Usage priced for vendors with no connected bill (estimate)", round(aiCost.estimated, 2)],
					["  Cloud AI services", aiCost.basis === "scoped" ? "not split by person or machine" : aiCost.cloudAi === null ? "not connected" : round(aiCost.cloudAi, 2)],
					["", ""],
				] as Cell[][])
			: []),
		["With subscriptions (seats + charged)", round(t.withSubscriptions, 2)],
		["  Seats, prorated to the window", round(t.seatCost, 2)],
		["  Seats nobody holds", round(t.unassignedSeatCost, 2)],
		// SHIELD: extra usage and charges, inside the seats figure, each with where it came from.
		["  Of which extra usage and charges", round(t.chargeCost, 2)],
		...(report.planCharges?.items ?? []).map((item): Cell[] => [`    ${item.label} — ${item.sourceText}`, round(item.amount, 2)]),
		["  Charged per token", round(t.chargedCost, 2)],
		["Without subscriptions (all tokens at API rates)", round(t.withoutSubscriptions, 2)],
		["Subscription savings", round(t.subscriptionSavings ?? t.coveredValue - t.seatCost, 2)],
		["Covered by seats, at API rates", round(t.coveredValue, 2)],
		["Plan use with no subscription on record, at API rates", round(t.untrackedValue, 2)],
		["Requests", t.responses],
		["Tokens", t.tokens],
		["Requests on a model with no price", t.unpricedResponses],
		["", ""],
		["Shadow AI tools", report.shadow.summary.tools],
		["People involved in shadow AI", report.shadow.summary.people],
		["Shadow usage at API rates", round(report.shadow.summary.value, 2)],
		["API keys seen", report.shadow.summary.keys],
		["", ""],
		["Notes", ""],
		[
			"Covered and untracked amounts are what that usage would cost at list API rates. They are not money spent and are not in the with-subscriptions total.",
			"",
		],
		[
			"Seat cost on machine, project, model and tool sheets is each person's seats split by their share of usage there.",
			"",
		],
		...(capped(usage) ? [[`Usage records capped at ${RAW_LIMIT.toLocaleString()} rows; narrow the window for the rest.`, ""]] : []),
		...(capped(web) ? [[`AI website records capped at ${RAW_LIMIT.toLocaleString()} rows.`, ""]] : []),
		...(capped(network) ? [[`Network records capped at ${RAW_LIMIT.toLocaleString()} rows.`, ""]] : []),
	];

	const usageRows: Cell[][] = usage.slice(0, RAW_LIMIT).map((row) => {
		// SHIELD: one response per row, so long-context prices apply by its own prompt.
		const priced = priceGroup(withLongContextOfRecord(row), prices);
		const coverage = reportsSubscription(String(row.auth_type ?? ""))
			? subscriptionFor(row, subscriptions)
				? "covered by seat"
				: "plan, no subscription on record"
			: "charged per token";
		const tokens =
			num(row.input_tokens) +
			num(row.output_tokens) +
			num(row.cache_read_tokens) +
			num(row.cache_write_tokens);
		return [
			String(row.timestamp ?? ""),
			String(row.user_name ?? ""),
			String(row.host_name ?? ""),
			String(row.tool ?? ""),
			String(row.model ?? ""),
			String(row.project ?? ""),
			String(row.repository ?? ""),
			String(row.auth_type ?? ""),
			String(row.plan ?? ""),
			num(row.overage_enabled) > 0 ? "yes" : "no",
			num(row.input_tokens),
			num(row.output_tokens),
			num(row.cache_read_tokens),
			num(row.cache_write_tokens),
			num(row.reasoning_tokens),
			tokens,
			round(priced.apiEquivalentCost, 6),
			coverage,
			priced.priceBasis === "unpriced" ? "no price" : priced.pricedAs || "",
			String(row.record_id ?? ""),
		];
	});

	const sheets: Sheet[] = [
		{ name: "Summary", rows: summary },
		{
			name: "Usage (raw)",
			rows: [
				[
					"Timestamp (UTC)",
					"Person",
					"Machine",
					"Tool",
					"Model",
					"Project",
					"Repository",
					"Auth",
					"Plan",
					"Overage enabled",
					"Input tokens",
					"Output tokens",
					"Cache read tokens",
					"Cache write tokens",
					"Reasoning tokens",
					"Total tokens",
					"Value at API rates (USD)",
					"Billing",
					"Priced as",
					"Record id",
				],
				...usageRows,
			],
		},
		...(report.byDepartment?.rows.length ? [breakdownSheet("By department", "Department", report.byDepartment)] : []),
		breakdownSheet("By person", "Person", report.byPerson),
		breakdownSheet("By machine", "Machine", report.byMachine),
		breakdownSheet("By project", "Project", report.byProject),
		breakdownSheet("By model", "Model", report.byModel),
		breakdownSheet("By tool", "Tool", report.byTool),
		{
			name: "Shadow AI",
			rows: [
				[
					"Status",
					"Kind",
					"Name",
					"Vendor",
					"Plan",
					"People without a seat",
					"People with a seat",
					"Machines",
					"Requests",
					"Tokens",
					"Value at API rates (USD)",
					"Hours in use",
					"Connections",
					"API keys (fingerprints)",
					"First seen",
					"Last seen",
				],
				...report.shadow.items.map((item) => [
					item.status,
					item.kind,
					item.name,
					item.vendor,
					item.plan ?? "",
					item.people.join(", "),
					item.coveredPeople.join(", "),
					item.machines.join(", "),
					item.responses,
					item.tokens,
					round(item.value),
					round(item.seconds / 3600, 2),
					item.samples,
					item.keys.join(", "),
					item.firstSeen,
					item.lastSeen,
				]),
			],
		},
		{
			name: "Cost against output",
			rows: [
				[
					"Repository",
					"With subscriptions (USD)",
					"Without subscriptions (USD)",
					"Lines added",
					"Lines removed",
					"Sessions",
				],
				...report.output.map((row) => [
					row.repository,
					round(row.withSubscriptions),
					round(row.withoutSubscriptions),
					row.linesAdded,
					row.linesRemoved,
					row.sessions,
				]),
			],
		},
		{
			name: "AI websites (raw)",
			rows: [
				["Timestamp (UTC)", "Person", "Machine", "Service", "Seconds", "Timezone"],
				...web
					.slice(0, RAW_LIMIT)
					.map((row) => [
						String(row.timestamp ?? ""),
						String(row.user_name ?? ""),
						String(row.host_name ?? ""),
						String(row.service ?? ""),
						num(row.seconds),
						String(row.timezone ?? ""),
					]),
			],
		},
		{
			name: "AI network traffic (raw)",
			rows: [
				[
					"First seen (UTC)",
					"Last seen (UTC)",
					"Person",
					"Machine",
					"Provider",
					"Process",
					"Process path",
					"OS user",
					"Samples",
					"API keys (fingerprints)",
				],
				...network.slice(0, RAW_LIMIT).map((row) => {
					// SHIELD: hint fingerprint tokens only, never a character of a key.
					const keys = parseKeyPrints(row.key_fingerprints)
						.map((fp) => [keyHintToken(fp.hintHash), fp.variable && `(${fp.variable})`].filter(Boolean).join(" "))
						.join(", ");
					return [
						String(row.first_seen ?? ""),
						String(row.last_seen ?? ""),
						String(row.user_name ?? ""),
						String(row.host_name ?? ""),
						String(row.provider ?? ""),
						String(row.process ?? ""),
						String(row.process_path ?? ""),
						String(row.os_user ?? ""),
						num(row.samples),
						keys,
					];
				}),
			],
		},
	];

	const byDataset: Record<ExportDataset, string> = {
		summary: "Summary",
		usage: "Usage (raw)",
		people: "By person",
		machines: "By machine",
		projects: "By project",
		models: "By model",
		tools: "By tool",
		shadow: "Shadow AI",
		output: "Cost against output",
		websites: "AI websites (raw)",
		network: "AI network traffic (raw)",
	};
	const sheet = sheets.find((candidate) => candidate.name === byDataset[dataset]);
	return toCsv(sheet ? sheet.rows : []);
}
