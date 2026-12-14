"use client";

/**
 * Compliance → Overview.
 *
 * The state of the controls, in the order a reviewer asks about them: is
 * sensitive data being stopped, what was stopped and whose, what is under
 * legal hold, who has been looking at what, and how long everything is kept.
 * Each panel is a way into the report behind it.
 */

import { useNarrowToBucket } from "@/components/charts/narrow-bucket";
import Link from "next/link";
import { useCallback, useEffect } from "react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, ArrowRight, Gavel, ListChecks, ScrollText, ShieldAlert, ShieldCheck } from "lucide-react";
import getMessage from "@/constants/messages";
import IntermediateState from "@/components/(playground)/intermediate-state";
import EntityLink from "@/components/(playground)/collector/entity-link";
import { Panel, Tile } from "@/components/(playground)/compliance/parts";
import { actionLabel } from "@/components/(playground)/compliance/audit-log";
import { kindLabel } from "@/components/(playground)/compliance/labels";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import type { ComplianceOverview } from "@/lib/platform/compliance/overview";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { useDemoSnapshot } from "@/components/(playground)/demo/demo-banner";

const SERIES = { blocked: "#dc2626", redacted: "#d97706", warned: "#a8a29e" };

const m = getMessage();

const GUARD_WORDS: Record<string, { label: string; tone: string; says: string }> = {
	block: {
		label: m.COMPLIANCE_OVERVIEW_GUARD_BLOCK_LABEL,
		tone: "text-emerald-600 dark:text-emerald-400",
		says: m.COMPLIANCE_OVERVIEW_GUARD_BLOCK_SAYS,
	},
	warn: {
		label: m.COMPLIANCE_OVERVIEW_GUARD_WARN_LABEL,
		tone: "text-amber-600 dark:text-amber-400",
		says: m.COMPLIANCE_OVERVIEW_GUARD_WARN_SAYS,
	},
	off: {
		label: m.COMPLIANCE_OVERVIEW_GUARD_OFF_LABEL,
		tone: "text-red-600 dark:text-red-400",
		says: m.COMPLIANCE_OVERVIEW_GUARD_OFF_SAYS,
	},
};

// SHIELD: workspace isolation — the pages behind these figures (Data protection,
// Prompt injection, Policies, People, Computers, Coding agents) are Security's:
// Compliance shows the figures here, without links into another workspace.

function More({ href, children }: { href: string; children: React.ReactNode }) {
	return (
		<Link href={href} className="inline-flex items-center gap-1 text-xs text-sky-700 hover:underline dark:text-sky-400">
			{children}
			<ArrowRight className="h-3 w-3" />
		</Link>
	);
}

export default function Overview() {
	// SHIELD: drill-down (drill3) — a trend bar narrows the shared time range to its bucket.
	const narrowToBucket = useNarrowToBucket();
	// SHIELD: demo — Legal holds is not part of the demo, so no link to it.
	const inDemo = Boolean(useDemoSnapshot());
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<ComplianceOverview>();

	const load = useCallback(() => {
		fireRequest({
			body: JSON.stringify(getFilterParamsForDashboard(filter)),
			requestType: "POST",
			url: "/api/compliance/overview",
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter]);

	useEffect(() => {
		if (filter.timeLimit.start && filter.timeLimit.end && pingStatus === "success") load();
	}, [filter, load, pingStatus]);

	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	if (error) return <p className="text-sm text-red-600 dark:text-red-400">{m.COMPLIANCE_OVERVIEW_LOAD_ERROR}</p>;

	const o = data as ComplianceOverview | undefined;
	if (!o) return <IntermediateState type="nodata" />;
	const guard = GUARD_WORDS[o.guard.level] || GUARD_WORDS.off;

	return (
		<div className="flex flex-col gap-4">
			{o.guard.level === "off" ? (
				<div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/40">
					<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
					<div className="text-sm">
						<p className="font-medium text-amber-900 dark:text-amber-200">{m.COMPLIANCE_OVERVIEW_GUARD_OFF_TITLE}</p>
						<p className="mt-0.5 text-amber-800 dark:text-amber-300">
							{m.COMPLIANCE_OVERVIEW_GUARD_OFF_PREFIX}{" "}
							<span className="font-medium">
								{m.COMPLIANCE_OVERVIEW_GUARD_OFF_LINK}
							</span>{" "}
							{m.COMPLIANCE_OVERVIEW_GUARD_OFF_SUFFIX}
						</p>
					</div>
				</div>
			) : null}

			<div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
				<Tile label={m.COMPLIANCE_OVERVIEW_TILE_BLOCKED} value={o.dataProtection.blocked} hint={m.COMPLIANCE_OVERVIEW_TILE_BLOCKED_HINT} tone="text-red-600 dark:text-red-400" />
				<Tile label={m.COMPLIANCE_OVERVIEW_TILE_REDACTED} value={o.dataProtection.redacted} hint={m.COMPLIANCE_OVERVIEW_TILE_REDACTED_HINT} tone="text-amber-600 dark:text-amber-400" />
				<Tile label={m.COMPLIANCE_OVERVIEW_TILE_PEOPLE} value={o.dataProtection.people} />
				<Tile label={m.COMPLIANCE_OVERVIEW_TILE_COMPUTERS} value={o.guard.computers} hint={m.COMPLIANCE_OVERVIEW_TILE_COMPUTERS_HINT} />
				<Tile href={inDemo ? undefined : "/compliance/legal-holds"} label={m.COMPLIANCE_OVERVIEW_TILE_HOLDS} value={o.holds.active} tone={o.holds.active ? "text-sky-700 dark:text-sky-400" : undefined} />
				<Tile href={o.audit ? "/compliance/audit-log?category=access" : undefined} label={m.COMPLIANCE_OVERVIEW_TILE_FAILED_SIGN_INS} value={o.audit?.failedSignIns ?? 0} tone={o.audit?.failedSignIns ? "text-red-600 dark:text-red-400" : undefined} />
			</div>

			<div className="grid gap-4 lg:grid-cols-3">
				<div className="lg:col-span-2">
					<Panel title={m.COMPLIANCE_OVERVIEW_STOPPED_TITLE}>
						{o.dataProtection.events ? (
							<div className="h-56">
								<ResponsiveContainer width="100%" height="100%">
									<BarChart data={o.dataProtection.trend} className="cursor-pointer" onClick={narrowToBucket((o.dataProtection.trend).map((t) => t.bucket))}>
										<CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" vertical={false} />
										<XAxis dataKey="bucket" tick={{ fontSize: 11 }} />
										<YAxis allowDecimals={false} tick={{ fontSize: 11 }} width={32} />
										<Tooltip />
										<Legend wrapperStyle={{ fontSize: 12 }} />
										<Bar dataKey="blocked" name={m.COMPLIANCE_OVERVIEW_SERIES_BLOCKED} stackId="a" fill={SERIES.blocked} />
										<Bar dataKey="redacted" name={m.COMPLIANCE_OVERVIEW_SERIES_REDACTED} stackId="a" fill={SERIES.redacted} />
										<Bar dataKey="warned" name={m.COMPLIANCE_OVERVIEW_SERIES_WARNED} stackId="a" fill={SERIES.warned} />
									</BarChart>
								</ResponsiveContainer>
							</div>
						) : (
							<p className="text-sm text-stone-500 dark:text-stone-400">{m.COMPLIANCE_OVERVIEW_NOTHING_STOPPED}</p>
						)}
					</Panel>
				</div>

				<Panel title={m.COMPLIANCE_OVERVIEW_CONTROLS_TITLE}>
					<dl className="space-y-3 text-sm">
						<div>
							<dt className="flex items-center gap-1.5 font-medium text-stone-900 dark:text-stone-100">
								<ShieldCheck className="h-3.5 w-3.5" /> {m.COMPLIANCE_OVERVIEW_CODING_AGENTS}
							</dt>
							<dd className={`mt-0.5 font-medium ${guard.tone}`}>{guard.label}</dd>
							<dd className="text-xs text-stone-500 dark:text-stone-400">
								{guard.says}
								{o.guard.level !== "off" ? m.COMPLIANCE_OVERVIEW_SECRET_FILES(Boolean(o.guard.files)) : ""}
							</dd>
						</div>
						{o.injection ? (
							<div>
								<dt className="flex items-center gap-1.5 font-medium text-stone-900 dark:text-stone-100">
									<ShieldAlert className="h-3.5 w-3.5" /> {m.COMPLIANCE_OVERVIEW_INJECTION_TITLE}
								</dt>
								<dd className="mt-0.5 text-stone-700 dark:text-stone-300">
									{m.COMPLIANCE_OVERVIEW_INJECTION_AGENTS(o.injection.agentsMode)} · {m.COMPLIANCE_OVERVIEW_INJECTION_GATEWAY(o.injection.gatewayMode)}
								</dd>
								<dd className="text-xs text-stone-500 dark:text-stone-400">
									{m.COMPLIANCE_OVERVIEW_INJECTION_DETECTIONS}: {o.injection.events.toLocaleString()} · {m.COMPLIANCE_OVERVIEW_INJECTION_BLOCKED}:{" "}
									<span className={o.injection.blocked ? "text-red-600 dark:text-red-400" : undefined}>{o.injection.blocked.toLocaleString()}</span>
								</dd>
							</div>
						) : null}
						{o.policies ? (
							<div>
								<dt className="flex items-center gap-1.5 font-medium text-stone-900 dark:text-stone-100">
									<ListChecks className="h-3.5 w-3.5" /> {m.COMPLIANCE_OVERVIEW_POLICIES_TITLE}
								</dt>
								<dd className="text-xs text-stone-500 dark:text-stone-400">
									{m.COMPLIANCE_OVERVIEW_POLICIES_VIOLATIONS}: {o.policies.violations.toLocaleString()} · {m.COMPLIANCE_OVERVIEW_INJECTION_BLOCKED}:{" "}
									<span className={o.policies.blocked ? "text-red-600 dark:text-red-400" : undefined}>{o.policies.blocked.toLocaleString()}</span>
								</dd>
							</div>
						) : null}
						<div>
							<dt className="flex items-center gap-1.5 font-medium text-stone-900 dark:text-stone-100">
								<Gavel className="h-3.5 w-3.5" /> {m.COMPLIANCE_OVERVIEW_HOLDS_TITLE}
							</dt>
							<dd className="mt-0.5 text-stone-700 dark:text-stone-300">
								{o.holds.active
									? m.COMPLIANCE_OVERVIEW_HOLDS_ACTIVE(o.holds.active, o.holds.custodians, o.holds.recordsHeld)
									: m.COMPLIANCE_OVERVIEW_HOLDS_NONE}
								{o.holds.released ? m.COMPLIANCE_OVERVIEW_HOLDS_RELEASED(o.holds.released) : ""}
							</dd>
							{inDemo ? null : (
								<dd className="mt-1">
									<More href="/compliance/legal-holds">{m.COMPLIANCE_OVERVIEW_HOLDS_TITLE}</More>
								</dd>
							)}
						</div>
						<div>
							<dt className="flex items-center gap-1.5 font-medium text-stone-900 dark:text-stone-100">
								<ScrollText className="h-3.5 w-3.5" /> {m.COMPLIANCE_OVERVIEW_AUDIT_TITLE}
							</dt>
							<dd className="mt-0.5 text-stone-700 dark:text-stone-300">
								{o.audit
									? m.COMPLIANCE_OVERVIEW_AUDIT_SUMMARY(o.audit.records, o.audit.changes, o.audit.access, o.audit.denied)
									: m.COMPLIANCE_OVERVIEW_AUDIT_ADMINS_ONLY}
							</dd>
							{o.audit ? (
								<dd className="mt-1">
									<More href="/compliance/audit-log">{m.COMPLIANCE_OVERVIEW_AUDIT_TITLE}</More>
								</dd>
							) : null}
						</div>
					</dl>
				</Panel>
			</div>

			<div className="grid gap-4 lg:grid-cols-3">
				<Panel title={m.COMPLIANCE_OVERVIEW_KINDS_TITLE}>
					<ul className="space-y-1.5 text-sm">
						{o.dataProtection.topKinds.map((k) => (
							<li key={k.kind} className="flex items-center justify-between gap-2">
								<span className="truncate text-stone-800 dark:text-stone-200">
									{kindLabel(k.kind)}
								</span>
								<span className="tabular-nums text-stone-500 dark:text-stone-400">{k.events.toLocaleString()}</span>
							</li>
						))}
						{!o.dataProtection.topKinds.length ? <li className="text-stone-500 dark:text-stone-400">{m.COMPLIANCE_OVERVIEW_NOTHING_YET}</li> : null}
					</ul>
				</Panel>

				<Panel title={m.COMPLIANCE_OVERVIEW_PEOPLE_TITLE}>
					<ul className="space-y-1.5 text-sm">
						{o.dataProtection.topPeople.map((p) => (
							<li key={p.userName} className="flex items-center justify-between gap-2">
								<EntityLink kind="person" name={p.userName} className="truncate text-stone-800 dark:text-stone-200" />
								<span className="tabular-nums text-stone-500 dark:text-stone-400">
									{p.events.toLocaleString()}
									{p.blocked ? <span className="ml-1 text-red-600 dark:text-red-400">{m.COMPLIANCE_OVERVIEW_PERSON_BLOCKED(p.blocked)}</span> : null}
								</span>
							</li>
						))}
						{!o.dataProtection.topPeople.length ? <li className="text-stone-500 dark:text-stone-400">{m.COMPLIANCE_OVERVIEW_NOBODY_YET}</li> : null}
					</ul>
				</Panel>

				<Panel title={m.COMPLIANCE_OVERVIEW_ACCESS_TITLE} actions={o.audit ? <More href="/compliance/audit-log?category=access">{m.COMPLIANCE_OVERVIEW_ACCESS_LINK}</More> : undefined}>
					{o.audit ? (
						<ul className="space-y-1.5 text-sm">
							{o.audit.recentAccess.map((a, i) => (
								<li key={`${a.at}-${i}`}>
									<div className="truncate text-stone-800 dark:text-stone-200">{a.actor || m.COMPLIANCE_OVERVIEW_ACCESS_UNKNOWN_ACTOR}</div>
									<div className="truncate text-xs text-stone-500 dark:text-stone-400">
										{actionLabel(a.action)}
										{a.target ? ` · ${a.target}` : ""} · {formatDateTime(a.at)}
									</div>
								</li>
							))}
							{!o.audit.recentAccess.length ? <li className="text-stone-500 dark:text-stone-400">{m.COMPLIANCE_OVERVIEW_ACCESS_NONE}</li> : null}
						</ul>
					) : (
						<p className="text-sm text-stone-500 dark:text-stone-400">{m.COMPLIANCE_OVERVIEW_ACCESS_ADMINS_ONLY}</p>
					)}
				</Panel>
			</div>

			<Panel title={m.COMPLIANCE_OVERVIEW_CODING_TITLE}>
				{o.codingAgents.sessions ? (
					<div className="grid gap-4 lg:grid-cols-3">
						<div className="lg:col-span-2">
							<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
								<Tile label={m.COMPLIANCE_OVERVIEW_TILE_SESSIONS} value={o.codingAgents.sessions} hint={m.COMPLIANCE_OVERVIEW_PEOPLE_COUNT(o.codingAgents.people)} />
								<Tile
									label={m.COMPLIANCE_OVERVIEW_TILE_BYPASSED}
									value={o.codingAgents.permissionsBypassed}
									hint={m.COMPLIANCE_OVERVIEW_TILE_BYPASSED_HINT}
									tone={o.codingAgents.permissionsBypassed ? "text-amber-600 dark:text-amber-400" : undefined}
								/>
								<Tile
									label={m.COMPLIANCE_OVERVIEW_TILE_CAPTURE_REDUCED}
									value={o.codingAgents.captureReduced}
									hint={m.COMPLIANCE_OVERVIEW_TILE_CAPTURE_REDUCED_HINT}
									tone={o.codingAgents.captureReduced ? "text-amber-600 dark:text-amber-400" : undefined}
								/>
								<Tile
									label={m.COMPLIANCE_OVERVIEW_TILE_GUARDED}
									value={o.codingAgents.guarded}
									hint={m.COMPLIANCE_OVERVIEW_TILE_GUARDED_HINT}
									tone={o.codingAgents.guarded ? "text-red-600 dark:text-red-400" : undefined}
								/>
								<Tile label={m.COMPLIANCE_OVERVIEW_TILE_COMMITS} value={o.codingAgents.commits} hint={m.COMPLIANCE_OVERVIEW_TILE_COMMITS_HINT(o.codingAgents.pullRequests)} />
								<Tile label={m.COMPLIANCE_OVERVIEW_TILE_EDITS} value={o.codingAgents.editsAccepted} hint={m.COMPLIANCE_OVERVIEW_TILE_EDITS_HINT(o.codingAgents.editsRejected)} />
								<Tile
									label={m.COMPLIANCE_OVERVIEW_TILE_FANOUT}
									value={o.codingAgents.subagentFanout}
									hint={m.COMPLIANCE_OVERVIEW_TILE_FANOUT_HINT}
									tone={o.codingAgents.subagentFanout ? "text-amber-600 dark:text-amber-400" : undefined}
								/>
								<Tile
									label={m.COMPLIANCE_OVERVIEW_TILE_BILLING_UNKNOWN}
									value={o.codingAgents.billingUnknown}
									hint={m.COMPLIANCE_OVERVIEW_TILE_BILLING_UNKNOWN_HINT}
									tone={o.codingAgents.billingUnknown ? "text-amber-600 dark:text-amber-400" : undefined}
								/>
							</div>
						</div>
						<div className="space-y-4 text-sm">
							<div>
								<div className="mb-1 text-xs font-medium text-stone-500 dark:text-stone-400">{m.COMPLIANCE_OVERVIEW_BY_TOOL}</div>
								<ul className="space-y-1">
									{o.codingAgents.byVendor.map((v) => (
										<li key={v.vendor} className="flex items-center justify-between gap-2">
											<span className="truncate text-stone-800 dark:text-stone-200">{v.vendor}</span>
											<span className="tabular-nums text-stone-500 dark:text-stone-400">{v.sessions.toLocaleString()}</span>
										</li>
									))}
								</ul>
							</div>
							<div>
								<div className="mb-1 text-xs font-medium text-stone-500 dark:text-stone-400">{m.COMPLIANCE_OVERVIEW_BY_PERMISSION_MODE}</div>
								<ul className="space-y-1">
									{o.codingAgents.byPermissionMode.map((row) => (
										<li key={row.mode} className="flex items-center justify-between gap-2">
											<span className="truncate text-stone-800 dark:text-stone-200">{row.mode}</span>
											<span className="tabular-nums text-stone-500 dark:text-stone-400">{row.sessions.toLocaleString()}</span>
										</li>
									))}
								</ul>
							</div>
						</div>
					</div>
				) : (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.COMPLIANCE_OVERVIEW_CODING_NONE}</p>
				)}
			</Panel>

			<Panel title={m.COMPLIANCE_OVERVIEW_RETENTION_TITLE}>
				<div className="overflow-x-auto">
					<table className="w-full text-left text-sm">
						<thead className="text-xs text-stone-500 dark:text-stone-400">
							<tr className="border-b border-stone-200 dark:border-stone-800">
								<th className="py-2 pr-3 font-medium">{m.COMPLIANCE_OVERVIEW_RETENTION_COL_DATA}</th>
								<th className="py-2 pr-3 font-medium">{m.COMPLIANCE_OVERVIEW_RETENTION_COL_KEPT_FOR}</th>
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{o.retention.map((r) => (
								<tr key={r.source} className="border-b border-stone-100 last:border-0 dark:border-stone-800/60">
									<td className="py-1.5 pr-3">{r.source}</td>
									<td className="py-1.5 pr-3 text-stone-600 dark:text-stone-300">
										{r.days ? (r.days >= 365 ? m.COMPLIANCE_OVERVIEW_RETENTION_YEARS(Math.round((r.days / 365) * 10) / 10) : m.COMPLIANCE_OVERVIEW_RETENTION_DAYS(r.days)) : r.note}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
				<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">
					{m.COMPLIANCE_OVERVIEW_RETENTION_HOLD_NOTE}
				</p>
			</Panel>
		</div>
	);
}
