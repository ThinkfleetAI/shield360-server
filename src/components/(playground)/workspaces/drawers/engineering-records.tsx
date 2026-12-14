"use client";

import getMessage from "@/constants/messages";
import type { ProblemDetailView } from "@/lib/problems/shared";
import type { SloDetailView } from "@/lib/slo/shared";
import type { FlagDetail } from "@/lib/platform/flags/types";
import { formatDateTime } from "@/utils/date";
import DetailSheet, { DetailFacts, DetailSection, useDetailRead } from "../detail-sheet";

// SHIELD: workspace detail drawers — Engineering's records shown on Security's
// app page (its problems, SLOs and feature flags): the pages are
// Engineering's, so each opens a read-only panel in place. The reads are
// opened for Security (lib/modules/routes.ts WORKSPACE_DETAIL_READS) and keep
// their own permissions (observability.read, flags.read).

const pct = (value: number | null | undefined, digits = 2) => (value === null || value === undefined ? "" : `${(value * 100).toFixed(digits)}%`);
const when = (value: string | null | undefined) => (value ? formatDateTime(value) : "");

type Panel = { id: string; label: string; open: boolean; onOpenChange: (open: boolean) => void };

export function ProblemDetailSheet({ id, label, open, onOpenChange }: Panel) {
	const m = getMessage();
	const [read, retry] = useDetailRead<ProblemDetailView>(open ? `/api/telemetry/problems/${encodeURIComponent(id)}` : null);
	return (
		<DetailSheet open={open} onOpenChange={onOpenChange} title={read.state === "ready" ? read.data.title : label} description={m.WORKSPACE_DETAIL_PROBLEM_DESCRIPTION} read={read} onRetry={retry} testId="problem-detail-sheet">
			{(p) => (
				<>
					<DetailFacts
						rows={[
							{ label: m.WORKSPACE_DETAIL_STATUS, value: m.PROBLEM_STATUS_LABELS[p.status] || p.status },
							{ label: m.WORKSPACE_DETAIL_SEVERITY, value: m.PROBLEM_SEVERITY_LABELS[p.severity] || p.severity },
							{ label: m.WORKSPACE_DETAIL_PROBLEM_ROOT, value: p.rootCause?.label || p.rootLabel },
							{ label: m.WORKSPACE_DETAIL_PROBLEM_STARTED, value: when(p.startedAt) },
							{ label: m.WORKSPACE_DETAIL_PROBLEM_LAST_SIGNAL, value: when(p.lastSignalAt) },
							{ label: m.WORKSPACE_DETAIL_CLOSED, value: when(p.closedAt) },
							{ label: m.WORKSPACE_DETAIL_PROBLEM_SERVICES, value: p.affectedServices.toLocaleString() },
							{ label: m.WORKSPACE_DETAIL_PROBLEM_FAILED, value: p.failedRequests.toLocaleString() },
							{ label: m.WORKSPACE_DETAIL_PROBLEM_SIGNALS, value: p.signalCount.toLocaleString() },
							{ label: m.WORKSPACE_DETAIL_PROBLEM_INCIDENT, value: p.incident ? `${p.incident.title} · ${p.incident.status}` : "" },
						]}
					/>
					{p.summary?.text ? (
						<DetailSection title={m.WORKSPACE_DETAIL_PROBLEM_SUMMARY}>
							<p className="whitespace-pre-line text-sm text-text-primary">{p.summary.text}</p>
						</DetailSection>
					) : null}
				</>
			)}
		</DetailSheet>
	);
}

export function SloDetailSheet({ id, label, open, onOpenChange }: Panel) {
	const m = getMessage();
	const [read, retry] = useDetailRead<SloDetailView>(open ? `/api/telemetry/slos/${encodeURIComponent(id)}` : null);
	return (
		<DetailSheet open={open} onOpenChange={onOpenChange} title={read.state === "ready" ? read.data.name : label} description={m.WORKSPACE_DETAIL_SLO_DESCRIPTION} read={read} onRetry={retry} testId="slo-detail-sheet">
			{(s) => (
				<>
					<DetailFacts
						rows={[
							{ label: m.WORKSPACE_DETAIL_STATUS, value: s.snapshot ? m.SLO_STATUS_LABELS[s.snapshot.status] || s.snapshot.status : m.SLO_STATUS_LABELS.no_data },
							{ label: m.WORKSPACE_DETAIL_DESCRIPTION, value: s.description },
							{ label: m.WORKSPACE_DETAIL_SLO_INDICATOR, value: m.SLO_INDICATOR_LABELS[s.indicator] || s.indicator },
							{ label: m.WORKSPACE_DETAIL_SLO_TARGET, value: pct(s.target, 3) },
							{ label: m.WORKSPACE_DETAIL_SLO_WINDOW, value: m.WORKSPACE_DETAIL_SLO_WINDOW_VALUE(s.windowDays) },
							{ label: m.WORKSPACE_DETAIL_SLO_SLI, value: pct(s.snapshot?.sli, 3) },
							{ label: m.WORKSPACE_DETAIL_SLO_BUDGET, value: pct(s.snapshot?.budgetRemaining, 1) },
							{ label: m.WORKSPACE_DETAIL_SLO_BURN, value: s.snapshot?.burnRate === null || s.snapshot?.burnRate === undefined ? "" : s.snapshot.burnRate.toFixed(2) },
						]}
					/>
					<DetailSection title={m.WORKSPACE_DETAIL_SLO_ALERTS}>
						{s.alerts.length ? (
							<ul className="flex flex-col gap-1 text-sm">
								{s.alerts.slice(0, 10).map((a) => (
									<li key={a.id} className="flex flex-wrap justify-between gap-2">
										<span className="text-text-primary">{a.title}</span>
										<span className="text-xs text-tertiary">
											{a.status} · {when(a.firedAt)}
										</span>
									</li>
								))}
							</ul>
						) : (
							<p className="text-sm text-tertiary">{m.WORKSPACE_DETAIL_NONE}</p>
						)}
					</DetailSection>
				</>
			)}
		</DetailSheet>
	);
}

export function FlagDetailSheet({ id, label, open, onOpenChange }: Panel) {
	const m = getMessage();
	const [read, retry] = useDetailRead<FlagDetail>(open ? `/api/flags/${encodeURIComponent(id)}` : null);
	return (
		<DetailSheet open={open} onOpenChange={onOpenChange} title={label} description={m.WORKSPACE_DETAIL_FLAG_DESCRIPTION} read={read} onRetry={retry} testId="flag-detail-sheet">
			{({ flag, versions }) => (
				<>
					<DetailFacts
						rows={[
							{ label: m.WORKSPACE_DETAIL_FLAG_STATE, value: flag.archived ? m.APP_FLAGS_ARCHIVED : flag.on ? m.APP_FLAGS_ON : m.APP_FLAGS_OFF },
							{ label: m.WORKSPACE_DETAIL_DESCRIPTION, value: flag.description || (flag.name !== flag.key ? flag.name : "") },
							{ label: m.WORKSPACE_DETAIL_FLAG_VARIATIONS, value: flag.variations.length.toLocaleString() },
							{ label: m.WORKSPACE_DETAIL_FLAG_RULES, value: flag.rules.length.toLocaleString() },
							{ label: m.WORKSPACE_DETAIL_FLAG_VERSION, value: String(flag.version) },
							{ label: m.WORKSPACE_DETAIL_UPDATED, value: when(flag.updatedAt) },
						]}
					/>
					<DetailSection title={m.WORKSPACE_DETAIL_FLAG_HISTORY}>
						{versions.length ? (
							<ul className="flex flex-col gap-1 text-sm">
								{versions.slice(0, 5).map((v) => (
									<li key={v.version} className="flex flex-wrap justify-between gap-2">
										<span className="text-text-primary">
											{v.version} · {v.change}
										</span>
										<span className="text-xs text-tertiary">{when(v.createdAt)}</span>
									</li>
								))}
							</ul>
						) : (
							<p className="text-sm text-tertiary">{m.WORKSPACE_DETAIL_NONE}</p>
						)}
					</DetailSection>
				</>
			)}
		</DetailSheet>
	);
}
