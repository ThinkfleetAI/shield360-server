"use client";

/**
 * SHIELD: security per app — an app's Security tab under Applications &
 * agents: what guards blocked, redacted or warned about in it, prompt
 * injection found, evaluations that failed and sensitive data found in its
 * stored content, over the dashboard's window, with links into each report
 * filtered to the app.
 *
 * An app runs on servers and in containers, so the host and user on its
 * records are those, not people: the tab counts the app's calls and requests,
 * never people or computers.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ArrowUpRight, ShieldCheck } from "lucide-react";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, Tile } from "@/components/(playground)/compliance/parts";
import { kindLabel } from "@/components/(playground)/compliance/labels";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import type { AppSecurityReport } from "@/lib/security/app-security/report";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const SERIES = { guard: "#dc2626", injection: "#7c3aed", evaluations: "#d97706" };

/** A report screen filtered to the app. */
export function appLink(path: string, app: string): string {
	return `${path}${path.includes("?") ? "&" : "?"}app=${encodeURIComponent(app)}`;
}

function OpenLink({ href, label }: { href: string; label: string }) {
	return (
		<Link href={href} className="inline-flex items-center gap-1 text-xs text-sky-700 hover:underline dark:text-sky-400">
			{label}
			<ArrowUpRight className="h-3 w-3" />
		</Link>
	);
}

function CountList({ rows, empty }: { rows: { key: string; label: string; value: number; extra?: string; muted?: boolean }[]; empty: string }) {
	if (!rows.length) return <p className="text-sm text-stone-500 dark:text-stone-400">{empty}</p>;
	return (
		<ul className="space-y-1.5 text-sm">
			{rows.map((row) => (
				<li key={row.key} className="flex items-center justify-between gap-2">
					<span className="truncate text-stone-800 dark:text-stone-200">{row.label}</span>
					<span className="tabular-nums text-stone-500 dark:text-stone-400">
						{row.value.toLocaleString()}
						{row.extra ? <span className={`ml-1 ${row.muted ? "text-stone-400 dark:text-stone-500" : "text-red-600 dark:text-red-400"}`}>{row.extra}</span> : null}
					</span>
				</li>
			))}
		</ul>
	);
}

export default function AgentSecurityTab({ serviceName }: { serviceName: string }) {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<AppSecurityReport>();
	const router = useRouter();

	useEffect(() => {
		if (!serviceName || !filter.timeLimit.start || !filter.timeLimit.end || pingStatus !== "success") return;
		const params = getFilterParamsForDashboard(filter);
		fireRequest({
			body: JSON.stringify({ timeLimit: params.timeLimit, timezone: params.timezone, app: serviceName }),
			requestType: "POST",
			url: "/api/app-security",
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [serviceName, filter.timeLimit.start, filter.timeLimit.end, pingStatus]);

	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	if (error) return <p className="text-sm text-red-600 dark:text-red-400">{m.APP_SECURITY_LOAD_FAILED}</p>;

	const report = data as AppSecurityReport | undefined;
	if (!report) return <IntermediateState type="nodata" />;

	const { guard, injection, evaluations, findings, traffic } = report;
	const nothing = !guard?.events && !injection?.events && !evaluations?.failed && !findings?.findings;
	const app = report.app;

	return (
		<div className="flex flex-col gap-4">
			<div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
				{traffic ? <Tile label={m.APP_SECURITY_CALLS} value={traffic.calls} hint={m.APP_SECURITY_CALLS_HINT} /> : null}
				{traffic ? <Tile label={m.APP_SECURITY_REQUESTS} value={traffic.requests} hint={m.APP_SECURITY_REQUESTS_HINT} /> : null}
				<Tile label={m.APP_SECURITY_BLOCKED} value={guard?.blocked || 0} hint={m.APP_SECURITY_BLOCKED_HINT} tone="text-red-600 dark:text-red-400" />
				<Tile label={m.APP_SECURITY_REDACTED} value={guard?.redacted || 0} hint={m.APP_SECURITY_REDACTED_HINT} tone="text-amber-600 dark:text-amber-400" />
				<Tile label={m.APP_SECURITY_WARNED} value={guard?.warned || 0} />
				{injection ? <Tile label={m.APP_SECURITY_INJECTION} value={injection.events} hint={m.APP_SECURITY_INJECTION_HINT(injection.blocked)} /> : null}
				{evaluations ? <Tile label={m.APP_SECURITY_EVAL_FAILED} value={evaluations.failed} hint={m.APP_SECURITY_EVAL_FAILED_HINT(evaluations.evaluated)} /> : null}
				{findings ? <Tile label={m.APP_SECURITY_FINDINGS} value={findings.findings} hint={m.APP_SECURITY_FINDINGS_HINT(findings.distinctValues)} /> : null}
			</div>

			{report.unavailable.length ? (
				<p className="text-xs text-amber-700 dark:text-amber-400">{m.APP_SECURITY_UNAVAILABLE(report.unavailable.map((s) => m.APP_SECURITY_SECTION_LABELS[s] || s))}</p>
			) : null}

			{nothing ? (
				<div className="rounded-lg border border-dashed border-stone-300 p-8 text-center dark:border-stone-700">
					<ShieldCheck className="mx-auto h-8 w-8 text-emerald-600 dark:text-emerald-400" />
					<p className="mt-2 text-sm font-medium text-stone-900 dark:text-stone-100">{m.APP_SECURITY_EMPTY_TITLE}</p>
					<p className="mx-auto mt-1 max-w-xl text-sm text-stone-500 dark:text-stone-400">{m.APP_SECURITY_EMPTY_BODY}</p>
				</div>
			) : (
				<>
					<Panel title={m.APP_SECURITY_TREND}>
						<div className="h-56">
							<ResponsiveContainer width="100%" height="100%">
								<BarChart data={report.trend}>
									<CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" vertical={false} />
									<XAxis dataKey="bucket" tick={{ fontSize: 11 }} />
									<YAxis allowDecimals={false} tick={{ fontSize: 11 }} width={32} />
									<Tooltip />
									<Legend wrapperStyle={{ fontSize: 12 }} />
									{/* SHIELD: drill-down — a series opens its events for the app. */}
									<Bar dataKey="guard" name={m.APP_SECURITY_SERIES_GUARD} stackId="a" fill={SERIES.guard} className="cursor-pointer" onClick={() => router.push(appLink("/compliance/data-protection", app))} />
									<Bar dataKey="injection" name={m.APP_SECURITY_SERIES_INJECTION} stackId="a" fill={SERIES.injection} className="cursor-pointer" onClick={() => router.push(appLink("/compliance/prompt-injection", app))} />
									{/* Failed evaluations are kept in Engineering's evaluations: no link from Security. */}
									<Bar dataKey="evaluations" name={m.APP_SECURITY_SERIES_EVALUATIONS} stackId="a" fill={SERIES.evaluations} />
								</BarChart>
							</ResponsiveContainer>
						</div>
					</Panel>

					<div className="grid gap-4 lg:grid-cols-3">
						<Panel title={m.APP_SECURITY_KINDS} actions={<OpenLink href={appLink("/compliance/data-protection", app)} label={m.APP_SECURITY_OPEN_DATA_PROTECTION} />}>
							<CountList
								rows={(guard?.byKind || []).map((k) => ({ key: k.kind, label: kindLabel(k.kind), value: k.events, extra: k.blocked ? m.APP_SECURITY_BLOCKED_COUNT(k.blocked) : undefined }))}
								empty={m.APP_SECURITY_NONE}
							/>
							{guard?.byGuard.length ? (
								<>
									<h3 className="mb-1.5 mt-4 text-xs font-medium text-stone-500 dark:text-stone-400">{m.APP_SECURITY_GUARDS}</h3>
									<CountList rows={guard.byGuard.map((g) => ({ key: g.guard, label: g.guard, value: g.events }))} empty={m.APP_SECURITY_NONE} />
								</>
							) : null}
						</Panel>
						{injection ? (
							<Panel title={m.APP_SECURITY_RULES} actions={<OpenLink href={appLink("/compliance/prompt-injection", app)} label={m.APP_SECURITY_OPEN_INJECTION} />}>
								<CountList rows={injection.topRules.map((r) => ({ key: r.rule, label: r.rule, value: r.events }))} empty={m.APP_SECURITY_NONE} />
								{injection.byCategory.length ? (
									<>
										<h3 className="mb-1.5 mt-4 text-xs font-medium text-stone-500 dark:text-stone-400">{m.APP_SECURITY_CATEGORIES}</h3>
										<CountList
											rows={injection.byCategory.map((c) => ({ key: c.category, label: m.INJECTION_CATEGORY_LABELS[c.category] || c.category, value: c.events }))}
											empty={m.APP_SECURITY_NONE}
										/>
									</>
								) : null}
							</Panel>
						) : null}
						{/* SHIELD: workspace isolation — evaluations are Engineering's page; the failures show here. */}
						{evaluations ? (
							<Panel title={m.APP_SECURITY_EVALUATIONS}>
								<CountList
									rows={evaluations.byType.filter((t) => t.failed > 0).map((t) => ({ key: t.evaluation, label: t.evaluation, value: t.failed, extra: m.APP_SECURITY_OF_EVALUATED(t.evaluated), muted: true }))}
									empty={m.APP_SECURITY_NONE}
								/>
							</Panel>
						) : null}
						{findings ? (
							<Panel title={m.APP_SECURITY_SENSITIVE} actions={<OpenLink href={appLink("/sensitive-data", app)} label={m.APP_SECURITY_OPEN_SENSITIVE} />}>
								<CountList rows={findings.byEntity.map((e) => ({ key: e.entity, label: kindLabel(e.entity), value: e.findings }))} empty={m.APP_SECURITY_NONE} />
							</Panel>
						) : null}
					</div>
				</>
			)}

			<p className="text-xs text-stone-500 dark:text-stone-400">{m.APP_SECURITY_FOOTNOTE}</p>
		</div>
	);
}
