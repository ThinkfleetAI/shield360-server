"use client";

/**
 * Costs → Cost of code.
 *
 * What instrumented application code spends on model calls, by the service,
 * request and operation that made them, and the waste in it: retries,
 * repeated identical calls, uncached prompt prefixes, growing prompts and
 * premium models on short answers, each with a monthly estimate and example
 * traces. Also says how well cost is tied to code today, and what would tie
 * it closer.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import IntermediateState from "@/components/(playground)/intermediate-state";
import CostOfCodeSetup from "@/components/(playground)/costs/cost-of-code-setup";
import { Panel, ValueTile } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import { TraceCostLink } from "@/components/(playground)/workspaces/drawers/finance-records";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import { GROUP_BYS, groupPaths, groupVersions, shortSha, type GroupBy, type GroupedPath } from "@/lib/platform/cost-of-code/group";
import type {
	AuthorshipBucket,
	AuthorshipReport,
	Confidence,
	CostOfCodeReport,
	ReleaseAttribution,
	VersionComparison,
	WasteFinding,
} from "@/lib/platform/cost-of-code/types";
import { VERSION_THRESHOLDS } from "@/lib/platform/cost-of-code/versions";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const TH = "px-3 py-2 text-left font-medium";
const TD = "px-3 py-1.5";
const SELECT =
	"h-8 rounded-md border border-stone-200 bg-white px-2 text-xs text-stone-900 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100";
const HOTSPOT_ROWS = 50;

function money(value: number, currency = "USD"): string {
	const abs = Math.abs(value);
	const digits = abs >= 100 ? 0 : abs >= 1 ? 2 : abs > 0 && abs < 0.01 ? 4 : 2;
	return value.toLocaleString(undefined, { style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function pct(value: number | null): string {
	return value === null ? "—" : `${Math.round(value * 100)}%`;
}

function confidenceLabel(c: Confidence): string {
	const m = getMessage();
	return c === "high" ? m.COST_OF_CODE_CONFIDENCE_HIGH : c === "medium" ? m.COST_OF_CODE_CONFIDENCE_MEDIUM : m.COST_OF_CODE_CONFIDENCE_LOW;
}

function confidenceTone(c: Confidence): string {
	if (c === "high") return "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300";
	if (c === "medium") return "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-300";
	return "border-stone-200 bg-stone-50 text-stone-600 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300";
}

function basisLabel(basis: WasteFinding["priceBasis"]): string {
	const m = getMessage();
	if (basis === "exact") return m.COST_OF_CODE_BASIS_EXACT;
	if (basis === "family") return m.COST_OF_CODE_BASIS_FAMILY;
	if (basis === "blended") return m.COST_OF_CODE_BASIS_BLENDED;
	return m.COST_OF_CODE_BASIS_RECORDED;
}

const n = (f: WasteFinding, key: string) => Number(f.metrics[key]) || 0;
const s = (f: WasteFinding, key: string) => String(f.metrics[key] ?? "");

/** The detector's name, what it saw, and what to do, worded from its numbers. */
function describe(f: WasteFinding): { title: string; evidence: string; fix: string } {
	const m = getMessage();
	switch (f.detector) {
		case "retries":
			return {
				title: m.COST_OF_CODE_DETECTOR_RETRIES,
				evidence: m.COST_OF_CODE_RETRIES_EVIDENCE(n(f, "failed"), n(f, "groups"), n(f, "maxAttempts")),
				fix: m.COST_OF_CODE_RETRIES_FIX,
			};
		case "redundant_calls":
			return {
				title: m.COST_OF_CODE_DETECTOR_REDUNDANT,
				evidence: m.COST_OF_CODE_REDUNDANT_EVIDENCE(n(f, "extraCalls"), n(f, "groups"), n(f, "contentMatched") === 1),
				fix: m.COST_OF_CODE_REDUNDANT_FIX,
			};
		case "no_prompt_cache":
			return {
				title: m.COST_OF_CODE_DETECTOR_NO_CACHE,
				evidence: m.COST_OF_CODE_NO_CACHE_EVIDENCE(n(f, "calls"), n(f, "prefixTokens"), pct(n(f, "cachedShare"))),
				fix: n(f, "automatic") === 1 ? m.COST_OF_CODE_NO_CACHE_FIX_AUTOMATIC : m.COST_OF_CODE_NO_CACHE_FIX_EXPLICIT,
			};
		case "prompt_bloat":
			return {
				title: m.COST_OF_CODE_DETECTOR_BLOAT,
				evidence: m.COST_OF_CODE_BLOAT_EVIDENCE(n(f, "before"), n(f, "after"), `+${pct(n(f, "growth"))}`),
				fix: m.COST_OF_CODE_BLOAT_FIX,
			};
		default:
			return {
				title: m.COST_OF_CODE_DETECTOR_OVERSIZED,
				evidence: m.COST_OF_CODE_OVERSIZED_EVIDENCE(n(f, "calls"), n(f, "outputP90"), n(f, "inputP50"), s(f, "alternative"), String(n(f, "priceRatio"))),
				fix: m.COST_OF_CODE_OVERSIZED_FIX(s(f, "alternative")),
			};
	}
}

function FindingRow({ finding, currency }: { finding: WasteFinding; currency: string }) {
	const m = getMessage();
	const { title, evidence, fix } = describe(finding);
	return (
		<li className="flex flex-col gap-2 border-b border-stone-100 py-3 first:pt-0 last:border-0 last:pb-0 dark:border-stone-800">
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<div className="flex min-w-0 flex-wrap items-baseline gap-2">
					<span className="text-sm font-semibold text-stone-900 dark:text-stone-100">{title}</span>
					<span className="truncate font-mono text-xs text-stone-500 dark:text-stone-400" title={m.COST_OF_CODE_PATH_LABEL(finding.service, finding.operation, finding.model)}>
						{m.COST_OF_CODE_PATH_LABEL(finding.service, finding.operation, finding.model)}
					</span>
					<span className={`rounded-sm border px-1.5 py-0.5 text-[11px] ${confidenceTone(finding.confidence)}`}>{confidenceLabel(finding.confidence)}</span>
				</div>
				<div className="text-right">
					<div className="text-sm font-semibold tabular-nums text-stone-900 dark:text-stone-100">
						{m.COST_OF_CODE_SAVINGS_RANGE(money(finding.monthlyLow, currency), money(finding.monthlyHigh, currency))}
					</div>
					<div className="text-[11px] text-stone-500 dark:text-stone-400">{m.COST_OF_CODE_WINDOW_WASTE(money(finding.windowWaste, currency))}</div>
				</div>
			</div>
			<p className="text-xs text-stone-700 dark:text-stone-300">
				{evidence}
				{finding.entry ? <span className="text-stone-500 dark:text-stone-400"> ({m.COST_OF_CODE_VIA_ENTRY(finding.entry)})</span> : null}
			</p>
			<p className="text-xs text-stone-500 dark:text-stone-400">{fix}</p>
			<div className="flex flex-wrap items-center gap-2 text-[11px] text-stone-500 dark:text-stone-400">
				<span>{basisLabel(finding.priceBasis)}</span>
				{/* SHIELD: workspace isolation — the example traces are Engineering's pages; each example opens its cost panel here. */}
				{finding.examples.map((ref, i) => (
					<TraceCostLink
						key={`${ref.traceId}-${ref.spanId}`}
						traceId={ref.traceId}
						spanId={ref.spanId}
						label={m.COST_OF_CODE_EXAMPLE(i + 1)}
						className="rounded-sm border border-stone-200 px-1.5 py-0.5 no-underline! hover:bg-stone-100 dark:border-stone-700 dark:hover:bg-stone-800"
					>
						{m.COST_OF_CODE_EXAMPLE(i + 1)}
					</TraceCostLink>
				))}
			</div>
		</li>
	);
}

function entryLabel(row: Pick<GroupedPath, "entry" | "entryKind">): string {
	const m = getMessage();
	if (row.entry) return row.entry;
	return row.entryKind === "self" ? m.COST_OF_CODE_ENTRY_SELF : m.COST_OF_CODE_ENTRY_UNKNOWN;
}

function HotspotTable({ rows, by, currency }: { rows: GroupedPath[]; by: GroupBy; currency: string }) {
	const m = getMessage();
	const showService = by !== "model";
	const showEntry = by === "path" || by === "entry";
	const showOperation = by === "path" || by === "operation";
	const showCode = by === "file" || by === "function" || (by === "path" && rows.some((r) => r.code));
	const showModel = by === "path" || by === "model";
	const showVersion = by === "version";
	return (
		<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
			<table className="w-full text-xs">
				<thead>
					<tr className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
						{showService ? <th className={TH}>{m.COST_OF_CODE_COL_SERVICE}</th> : null}
						{showEntry ? <th className={TH}>{m.COST_OF_CODE_COL_ENTRY}</th> : null}
						{showOperation ? <th className={TH}>{m.COST_OF_CODE_COL_OPERATION}</th> : null}
						{showCode ? <th className={TH}>{m.COST_OF_CODE_COL_CODE}</th> : null}
						{showModel ? <th className={TH}>{m.COST_OF_CODE_COL_MODEL}</th> : null}
						{showVersion ? <th className={TH}>{m.COST_OF_CODE_COL_VERSION}</th> : null}
						{showVersion ? <th className={TH}>{m.COST_OF_CODE_COL_COMMIT}</th> : null}
						<th className={`${TH} text-right`}>{m.COST_OF_CODE_COL_CALLS}</th>
						<th className={`${TH} text-right`}>{m.COST_OF_CODE_COL_COST}</th>
						<th className={`${TH} text-right`}>{m.COST_OF_CODE_COL_PER_CALL}</th>
						<th className={`${TH} text-right`}>{m.COST_OF_CODE_COL_PER_REQUEST}</th>
						<th className={`${TH} text-right`}>{m.COST_OF_CODE_COL_SHARE}</th>
						<th className={TH}>{m.COST_OF_CODE_COL_EXAMPLE}</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((row) => (
						<tr key={row.key} className="border-b border-stone-100 text-stone-800 last:border-0 dark:border-stone-900 dark:text-stone-200">
							{showService ? <td className={`${TD} whitespace-nowrap`}>{row.service}</td> : null}
							{showEntry ? (
								<td className={`${TD} max-w-[16rem] truncate font-mono ${row.entry ? "" : "italic text-stone-500 dark:text-stone-400"}`} title={entryLabel(row)}>
									{entryLabel(row)}
								</td>
							) : null}
							{showOperation ? (
								<td className={`${TD} max-w-56 truncate`} title={row.operation}>
									{row.operation}
								</td>
							) : null}
							{showCode ? (
								<td className={`${TD} max-w-[16rem] truncate font-mono text-stone-600 dark:text-stone-300`} title={row.code}>
									{row.code || (by === "path" ? "—" : <span className="font-sans italic text-stone-500 dark:text-stone-400">{m.COST_OF_CODE_CODE_NOT_REPORTED}</span>)}
								</td>
							) : null}
							{showModel ? <td className={`${TD} whitespace-nowrap font-mono`}>{row.model}</td> : null}
							{showVersion ? (
								<td className={`${TD} max-w-48 truncate font-mono`} title={row.version}>
									{row.version}
								</td>
							) : null}
							{showVersion ? <td className={`${TD} whitespace-nowrap font-mono text-stone-600 dark:text-stone-300`}>{row.commit ? shortSha(row.commit) : "—"}</td> : null}
							<td className={`${TD} text-right tabular-nums`}>{row.calls.toLocaleString()}</td>
							<td className={`${TD} text-right tabular-nums font-medium`}>{money(row.cost, currency)}</td>
							<td className={`${TD} text-right tabular-nums text-stone-600 dark:text-stone-300`}>{row.calls ? money(row.cost / row.calls, currency) : "—"}</td>
							<td className={`${TD} text-right tabular-nums text-stone-600 dark:text-stone-300`}>{row.traces ? money(row.cost / row.traces, currency) : "—"}</td>
							<td className={`${TD} text-right tabular-nums`}>{pct(row.share)}</td>
							{/* SHIELD: workspace detail drawers — the example's cost panel, in place of Engineering's trace page. */}
							<td className={TD}>
								{row.example ? (
									<TraceCostLink traceId={row.example.traceId} spanId={row.example.spanId} label={m.COST_OF_CODE_OPEN_TRACE}>
										{m.COST_OF_CODE_OPEN_TRACE}
									</TraceCostLink>
								) : (
									"—"
								)}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

function CoverageRow({ label, help, value }: { label: string; help: string; value: number | null }) {
	const width = value === null ? 0 : Math.round(value * 100);
	return (
		<li className="flex flex-col gap-1">
			<div className="flex items-baseline justify-between gap-3 text-sm">
				<span className="text-stone-800 dark:text-stone-200">{label}</span>
				<span className="tabular-nums font-medium text-stone-900 dark:text-stone-100">{pct(value)}</span>
			</div>
			<div className="h-1.5 w-full overflow-hidden rounded-sm bg-stone-100 dark:bg-stone-800" aria-hidden>
				<div className="h-full rounded-sm bg-emerald-500 dark:bg-emerald-400" style={{ width: `${width}%` }} />
			</div>
			<p className="text-xs text-stone-500 dark:text-stone-400">{help}</p>
		</li>
	);
}

const GROUP_LABEL: Record<GroupBy, () => string> = {
	path: () => getMessage().COST_OF_CODE_GROUP_PATH,
	service: () => getMessage().COST_OF_CODE_GROUP_SERVICE,
	entry: () => getMessage().COST_OF_CODE_GROUP_ENTRY,
	operation: () => getMessage().COST_OF_CODE_GROUP_OPERATION,
	file: () => getMessage().COST_OF_CODE_GROUP_FILE,
	function: () => getMessage().COST_OF_CODE_GROUP_FUNCTION,
	model: () => getMessage().COST_OF_CODE_GROUP_MODEL,
	version: () => getMessage().COST_OF_CODE_GROUP_VERSION,
};

function signedPct(value: number | null): string {
	if (value === null) return "—";
	const rounded = Math.round(value * 100);
	return `${rounded > 0 ? "+" : ""}${rounded}%`;
}

function changeTone(value: number | null | undefined): string {
	if (!value) return "text-stone-600 dark:text-stone-300";
	return value > 0 ? "text-red-700 dark:text-red-300" : "text-emerald-700 dark:text-emerald-300";
}

function releaseNote(release: ReleaseAttribution): string {
	const m = getMessage();
	switch (release.status) {
		case "attributed":
			return release.commits.length ? m.COST_OF_CODE_RELEASE_SUMMARY(release.commits.length, pct(release.agentShare), release.truncated) : m.COST_OF_CODE_RELEASE_NO_COMMITS;
		case "no_revision":
			return m.COST_OF_CODE_RELEASE_NO_REVISION;
		case "repository_not_in_project":
			return m.COST_OF_CODE_RELEASE_NOT_IN_PROJECT(release.repoKey);
		case "commits_not_walked":
			return m.COST_OF_CODE_RELEASE_NOT_WALKED;
		default:
			return m.COST_OF_CODE_RELEASE_NO_ACCESS;
	}
}

function ReleaseCell({ release }: { release: ReleaseAttribution | null }) {
	const m = getMessage();
	if (!release) return <span>—</span>;
	const note = releaseNote(release);
	if (release.status !== "attributed" || !release.commits.length) {
		return <span className="text-stone-500 dark:text-stone-400">{note}</span>;
	}
	return (
		<details>
			<summary className="cursor-pointer text-stone-700 dark:text-stone-200">{note}</summary>
			<div className="mt-1 flex flex-col gap-1">
				<span className="text-[11px] text-stone-500 dark:text-stone-400">{m.COST_OF_CODE_RELEASE_COMMITS_LABEL}</span>
				<ul className="flex flex-col gap-0.5">
					{release.commits.map((commit) => (
						<li key={commit.sha} className="flex flex-wrap gap-2">
							<a href={commit.url} target="_blank" rel="noopener noreferrer" className="font-mono text-emerald-700 hover:underline dark:text-emerald-300">
								{shortSha(commit.sha)}
							</a>
							<span className="text-stone-500 dark:text-stone-400">{m.COST_OF_CODE_RELEASE_COMMIT_LINE(pct(commit.agentShare), commit.addedLines)}</span>
						</li>
					))}
				</ul>
				<span className="text-[11px] text-stone-500 dark:text-stone-400">{m.COST_OF_CODE_RELEASE_PR_HINT}</span>
			</div>
		</details>
	);
}

function VersionsPanel({ comparisons, currency }: { comparisons: VersionComparison[]; currency: string }) {
	const m = getMessage();
	return (
		<Panel title={m.COST_OF_CODE_VERSIONS_TITLE}>
			<div className="flex flex-col gap-2">
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.COST_OF_CODE_VERSIONS_INTRO}</p>
				{comparisons.length ? (
					<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
						<table className="w-full text-xs">
							<thead>
								<tr className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
									<th className={TH}>{m.COST_OF_CODE_COL_SERVICE}</th>
									<th className={TH}>{m.COST_OF_CODE_COL_LATEST}</th>
									<th className={TH}>{m.COST_OF_CODE_COL_PREVIOUS}</th>
									<th className={`${TH} text-right`}>{m.COST_OF_CODE_COL_COST_PER_REQUEST}</th>
									<th className={`${TH} text-right`}>{m.COST_OF_CODE_COL_TOKENS_PER_REQUEST}</th>
									<th className={`${TH} text-right`}>{m.COST_OF_CODE_COL_CALLS_PER_REQUEST}</th>
									<th className={`${TH} text-right`}>{m.COST_OF_CODE_COL_MONTHLY}</th>
									<th className={TH}>{m.COST_OF_CODE_COL_RELEASE}</th>
								</tr>
							</thead>
							<tbody>
								{comparisons.map((c) => (
									<tr key={c.service} className="border-b border-stone-100 align-top text-stone-800 last:border-0 dark:border-stone-900 dark:text-stone-200">
										<td className={`${TD} whitespace-nowrap`}>{c.service}</td>
										<td className={TD}>
											<div className="max-w-40 truncate font-mono" title={c.latest.version}>
												{c.latest.version}
											</div>
											<div className="text-[11px] text-stone-500 dark:text-stone-400">{m.COST_OF_CODE_REQUESTS(c.latest.requests)}</div>
										</td>
										<td className={TD}>
											{c.previous ? (
												<>
													<div className="max-w-40 truncate font-mono" title={c.previous.version}>
														{c.previous.version}
													</div>
													<div className="text-[11px] text-stone-500 dark:text-stone-400">{m.COST_OF_CODE_REQUESTS(c.previous.requests)}</div>
												</>
											) : (
												<span className="text-stone-500 dark:text-stone-400">{m.COST_OF_CODE_VERSIONS_NONE_PREVIOUS}</span>
											)}
										</td>
										<td className={`${TD} text-right tabular-nums`}>
											<div>{money(c.latest.costPerRequest, currency)}</div>
											{c.delta ? <div className={`text-[11px] ${changeTone(c.delta.costPerRequest)}`}>{signedPct(c.delta.costPerRequestPct)}</div> : null}
										</td>
										<td className={`${TD} text-right tabular-nums`}>
											<div>{Math.round(c.latest.tokensPerRequest).toLocaleString()}</div>
											{c.delta ? <div className={`text-[11px] ${changeTone(c.delta.tokensPerRequest)}`}>{signedPct(c.delta.tokensPerRequestPct)}</div> : null}
										</td>
										<td className={`${TD} text-right tabular-nums`}>
											<div>{c.latest.callsPerRequest.toFixed(2)}</div>
											{c.delta ? <div className={`text-[11px] ${changeTone(c.delta.callsPerRequest)}`}>{signedPct(c.delta.callsPerRequestPct)}</div> : null}
										</td>
										<td className={`${TD} text-right tabular-nums ${changeTone(c.delta?.monthlyCost)}`}>
											{c.delta ? `${c.delta.monthlyCost > 0 ? "+" : ""}${money(c.delta.monthlyCost, currency)}` : "—"}
											{c.previous && !c.enoughTraffic ? (
												<div className="text-[11px] text-amber-700 dark:text-amber-300">{m.COST_OF_CODE_VERSIONS_LOW_TRAFFIC(VERSION_THRESHOLDS.minRequests)}</div>
											) : null}
										</td>
										<td className={`${TD} max-w-[20rem]`}>
											<ReleaseCell release={c.release} />
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				) : (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.COST_OF_CODE_NO_VERSIONS}</p>
				)}
			</div>
		</Panel>
	);
}

const BUCKET_LABEL: Record<AuthorshipBucket, () => string> = {
	agent: () => getMessage().COST_OF_CODE_BUCKET_AGENT,
	mixed: () => getMessage().COST_OF_CODE_BUCKET_MIXED,
	human: () => getMessage().COST_OF_CODE_BUCKET_HUMAN,
	unknown: () => getMessage().COST_OF_CODE_BUCKET_UNKNOWN,
};

function authorshipNote(report: AuthorshipReport): string | null {
	const m = getMessage();
	switch (report.status) {
		case "no_access":
			return m.COST_OF_CODE_AUTHORSHIP_NO_ACCESS;
		case "no_repositories":
			return m.COST_OF_CODE_AUTHORSHIP_NO_REPOSITORIES;
		case "no_file_paths":
			return m.COST_OF_CODE_AUTHORSHIP_NO_FILE_PATHS;
		case "no_matches":
			return m.COST_OF_CODE_AUTHORSHIP_NO_MATCHES(report.unmatchedFiles);
		case "unavailable":
			return m.COST_OF_CODE_AUTHORSHIP_UNAVAILABLE;
		default:
			return null;
	}
}

function AuthorshipSection({ report, currency }: { report: AuthorshipReport; currency: string }) {
	const m = getMessage();
	const note = authorshipNote(report);
	return (
		<div className="flex flex-col gap-2 border-l-2 border-stone-200 pl-4 dark:border-stone-700">
			<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.COST_OF_CODE_AUTHORSHIP_TITLE}</h3>
			<p className="text-xs text-stone-600 dark:text-stone-300">{m.COST_OF_CODE_AUTHORSHIP_METHOD(pct(report.agentAtLeast), pct(report.humanAtMost))}</p>
			{note ? (
				<p className="text-xs text-stone-500 dark:text-stone-400">{note}</p>
			) : (
				<>
					<table className="w-full text-xs">
						<thead>
							<tr className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
								<th className={TH}>{m.COST_OF_CODE_COL_AUTHORSHIP}</th>
								<th className={`${TH} text-right`}>{m.COST_OF_CODE_COL_PATHS}</th>
								<th className={`${TH} text-right`}>{m.COST_OF_CODE_COL_COST}</th>
								<th className={`${TH} text-right`}>{m.COST_OF_CODE_COL_PER_CALL}</th>
							</tr>
						</thead>
						<tbody>
							{report.buckets.map((b) => (
								<tr key={b.bucket} className="border-b border-stone-100 text-stone-800 last:border-0 dark:border-stone-900 dark:text-stone-200">
									<td className={TD}>{BUCKET_LABEL[b.bucket]()}</td>
									<td className={`${TD} text-right tabular-nums`}>{b.paths.toLocaleString()}</td>
									<td className={`${TD} text-right tabular-nums`}>{money(b.cost, currency)}</td>
									<td className={`${TD} text-right tabular-nums`}>{money(b.costPerCall, currency)}</td>
								</tr>
							))}
						</tbody>
					</table>
					{report.files.length ? (
						<table className="w-full text-xs">
							<thead>
								<tr className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
									<th className={TH}>{m.COST_OF_CODE_COL_FILE}</th>
									<th className={`${TH} text-right`}>{m.COST_OF_CODE_COL_AGENT_SHARE}</th>
									<th className={`${TH} text-right`}>{m.COST_OF_CODE_COL_COST}</th>
								</tr>
							</thead>
							<tbody>
								{report.files.slice(0, 10).map((f) => (
									<tr key={`${f.repoKey}|${f.repoPath}`} className="border-b border-stone-100 text-stone-800 last:border-0 dark:border-stone-900 dark:text-stone-200">
										<td className={`${TD} max-w-56 truncate font-mono`} title={`${f.repoKey}/${f.repoPath}`}>
											{f.repoPath}
										</td>
										<td className={`${TD} text-right tabular-nums`} title={m.COST_OF_CODE_FILE_LINES(f.agentLines, f.addedLines)}>
											{pct(f.agentShare)}
										</td>
										<td className={`${TD} text-right tabular-nums`}>{money(f.cost, currency)}</td>
									</tr>
								))}
							</tbody>
						</table>
					) : null}
					{report.unmatchedFiles ? <p className="text-[11px] text-stone-500 dark:text-stone-400">{m.COST_OF_CODE_AUTHORSHIP_UNMATCHED(report.unmatchedFiles)}</p> : null}
				</>
			)}
		</div>
	);
}

export default function CostOfCode() {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const [service, setService] = useState("");
	const [groupBy, setGroupBy] = useState<GroupBy>("path");
	// The service list comes from the unfiltered report, so choosing one does not empty the picker.
	const [services, setServices] = useState<string[]>([]);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<CostOfCodeReport>();

	const load = useCallback(() => {
		fireRequest({
			body: JSON.stringify({ ...getFilterParamsForDashboard(filter), service }),
			requestType: "POST",
			url: "/api/costs/code",
			responseDataKey: "data",
			successCb: (report: CostOfCodeReport) => {
				if (!service && report?.paths) setServices(Array.from(new Set(report.paths.map((p) => p.service))).sort());
			},
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter.timeLimit.start, filter.timeLimit.end, service]);

	useEffect(() => {
		if (pingStatus !== "pending") load();
	}, [pingStatus, load]);

	const grouped = useMemo(() => {
		if (groupBy === "version") return groupVersions(data?.versions ?? []);
		return data?.paths ? groupPaths(data.paths, groupBy) : [];
	}, [data, groupBy]);

	if (error && !data) {
		return (
			<div className="flex flex-col items-start gap-2 rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300">
				<p>{m.COST_OF_CODE_LOAD_FAILED}</p>
				<p className="text-xs">{String(error)}</p>
				<button type="button" onClick={load} className="rounded-md border border-red-300 px-2.5 py-1 text-xs font-medium hover:bg-red-100 dark:border-red-800 dark:hover:bg-red-900/40">
					{m.COST_OF_CODE_RETRY}
				</button>
			</div>
		);
	}
	if (!data) return <IntermediateState type={isLoading || !isFetched ? "loading" : "nodata"} />;

	const c = data.currency;
	const empty = !data.paths?.length;

	return (
		<div className="flex flex-col gap-4">
			<p className="max-w-4xl text-sm text-stone-600 dark:text-stone-300">{m.COST_OF_CODE_INTRO}</p>

			<div className="flex flex-wrap items-center gap-3">
				<label className="flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
					{m.COST_OF_CODE_SERVICE_FILTER}
					<select className={SELECT} value={service} onChange={(e) => setService(e.target.value)} disabled={isLoading}>
						<option value="">{m.COST_OF_CODE_ALL_SERVICES}</option>
						{services.map((name) => (
							<option key={name} value={name}>
								{name}
							</option>
						))}
					</select>
				</label>
				{isLoading ? <IntermediateState type="loading" classNames="w-auto p-0" /> : null}
			</div>

			<CostOfCodeSetup defaultOpen={empty} />

			{data.window.clamped ? <p className="text-xs text-amber-700 dark:text-amber-300">{m.COST_OF_CODE_CLAMPED(Math.round(data.window.days))}</p> : null}

			{empty ? (
				<div className="rounded-md border border-dashed border-stone-300 p-6 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">{m.COST_OF_CODE_EMPTY}</div>
			) : (
				<>
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
						<ValueTile href="#code-attribution" label={m.COST_OF_CODE_TILE_SPEND} value={money(data.totals.cost, c)} hint={m.COST_OF_CODE_TILE_SPEND_HELP(data.totals.calls.toLocaleString(), data.totals.services)} />
						<ValueTile href="#code-findings"
							label={m.COST_OF_CODE_TILE_SAVINGS}
							value={data.findings.length ? m.COST_OF_CODE_SAVINGS_RANGE(money(data.savings.monthlyLow, c), money(data.savings.monthlyHigh, c)) : money(0, c)}
							hint={m.COST_OF_CODE_TILE_SAVINGS_HELP(data.findings.length)}
							tone={data.findings.length ? "text-emerald-700 dark:text-emerald-300" : undefined}
						/>
						<ValueTile href="#code-attribution" label={m.COST_OF_CODE_TILE_PATHS} value={data.paths.length.toLocaleString()} hint={m.COST_OF_CODE_TILE_PATHS_HELP} />
						<ValueTile href="#code-attribution" label={m.COST_OF_CODE_TILE_COVERAGE} value={pct(data.totals.coverage.entry)} hint={m.COST_OF_CODE_TILE_COVERAGE_HELP(pct(data.totals.coverage.route))} />
					</div>

					{!data.pricesAvailable ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.COST_OF_CODE_NO_PRICES}</p> : null}

					<Panel id="code-findings" title={m.COST_OF_CODE_FINDINGS_TITLE}>
						{data.findings.length ? (
							<ul className="flex flex-col">
								{data.findings.map((f) => (
									<FindingRow key={f.id} finding={f} currency={c} />
								))}
							</ul>
						) : (
							<p className="text-sm text-stone-500 dark:text-stone-400">{m.COST_OF_CODE_NO_FINDINGS}</p>
						)}
					</Panel>

					<Panel
						title={m.COST_OF_CODE_HOTSPOTS_TITLE}
						actions={
							<label className="flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
								{m.COST_OF_CODE_GROUP_BY}
								<select className={SELECT} value={groupBy} onChange={(e) => setGroupBy(e.target.value as GroupBy)}>
									{GROUP_BYS.map((g) => (
										<option key={g} value={g}>
											{GROUP_LABEL[g]()}
										</option>
									))}
								</select>
							</label>
						}
					>
						<div className="flex flex-col gap-2">
							{groupBy === "version" && !grouped.length ? (
								<p className="text-sm text-stone-500 dark:text-stone-400">{m.COST_OF_CODE_NO_VERSIONS}</p>
							) : (
								<HotspotTable rows={grouped.slice(0, HOTSPOT_ROWS)} by={groupBy} currency={c} />
							)}
							{data.truncated ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.COST_OF_CODE_TRUNCATED(data.paths.length)}</p> : null}
						</div>
					</Panel>

					<VersionsPanel comparisons={data.comparisons ?? []} currency={c} />

					<Panel id="code-attribution" title={m.COST_OF_CODE_ATTRIBUTION_TITLE}>
						<div className="grid gap-6 lg:grid-cols-2">
							<ul className="flex flex-col gap-4">
								<CoverageRow label={m.COST_OF_CODE_COVERAGE_ENTRY} help={m.COST_OF_CODE_COVERAGE_ENTRY_HELP} value={data.totals.coverage.entry} />
								<CoverageRow label={m.COST_OF_CODE_COVERAGE_ROUTE} help={m.COST_OF_CODE_COVERAGE_ROUTE_HELP} value={data.totals.coverage.route} />
								<CoverageRow label={m.COST_OF_CODE_COVERAGE_CODE} help={m.COST_OF_CODE_COVERAGE_CODE_HELP} value={data.totals.coverage.code} />
								<CoverageRow label={m.COST_OF_CODE_COVERAGE_FILE} help={m.COST_OF_CODE_COVERAGE_FILE_HELP} value={data.totals.coverage.file ?? null} />
								<CoverageRow label={m.COST_OF_CODE_COVERAGE_VERSION} help={m.COST_OF_CODE_COVERAGE_VERSION_HELP} value={data.totals.coverage.version} />
								<CoverageRow label={m.COST_OF_CODE_COVERAGE_REVISION} help={m.COST_OF_CODE_COVERAGE_REVISION_HELP} value={data.totals.coverage.revision ?? null} />
								<CoverageRow label={m.COST_OF_CODE_COVERAGE_REPOSITORY} help={m.COST_OF_CODE_COVERAGE_REPOSITORY_HELP} value={data.totals.coverage.repository ?? null} />
							</ul>
							{data.authorship ? <AuthorshipSection report={data.authorship} currency={c} /> : null}
						</div>
					</Panel>
				</>
			)}

		</div>
	);
}
