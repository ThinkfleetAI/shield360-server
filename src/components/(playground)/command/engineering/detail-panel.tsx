"use client";

import { useState, type ReactNode } from "react";
import { SlideoutMenu } from "@/components/application/slideout-menus/slideout-menu";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import { fmtCount, fmtMs, fmtPct, fmtRate } from "@/components/(playground)/apm/format";
import getMessage from "@/constants/messages";
import type { EngCodeFinding, EngDeploy, EngEndpoint, EngExternalApi, EngHost, EngLogItem, EngMonitor, EngRepo, EngServiceRow, EngSignal, EngStatus } from "@/lib/command/engineering/shared";
import { ENG_PAGES, hostHref, logRecordHref, monitorHref, operationTracesHref, releaseHref, repoSecurityUrl, serviceLogsHref, serviceTracesHref, traceRecordHref } from "@/lib/command/engineering/view";
import { getRequestHeaders } from "@/utils/api";
import { StatusBar, when } from "./parts";

// SHIELD: Engineering command center — the side panel a row opens: what the
// row is, the figures behind its status, and what to do next, each inside
// Engineering (its explorers and pages). Acknowledging a problem or an
// incident calls that record's own route, which checks the caller's role.

export type EngSelection =
	| { kind: "service"; row: EngServiceRow }
	| { kind: "deploy"; row: EngDeploy }
	| { kind: "monitor"; row: EngMonitor }
	| { kind: "log"; row: EngLogItem }
	| { kind: "endpoint"; row: EngEndpoint }
	| { kind: "host"; row: EngHost }
	| { kind: "external"; row: EngExternalApi }
	| { kind: "signal"; row: EngSignal }
	| { kind: "repo"; row: EngRepo }
	| { kind: "finding"; row: EngCodeFinding };

function Facts({ rows }: { rows: [string, ReactNode][] }) {
	return (
		<dl className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-4 gap-y-2 text-sm">
			{rows.map(([label, value]) => (
				<div key={label} className="contents">
					<dt className="text-tertiary">{label}</dt>
					<dd className="min-w-0 wrap-break-word text-text-primary tabular-nums">{value}</dd>
				</div>
			))}
		</dl>
	);
}

type Action = { label: string; href?: string; external?: boolean; onPress?: () => void; primary?: boolean; pending?: boolean };

function Actions({ items }: { items: Action[] }) {
	if (!items.length) return null;
	return (
		<div className="flex flex-wrap gap-2">
			{items.map((a) =>
				a.href ? (
					<Button key={a.label} size="sm" color={a.primary ? "primary" : "secondary"} href={a.href} {...(a.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
						{a.label}
					</Button>
				) : (
					<Button key={a.label} size="sm" color={a.primary ? "primary" : "secondary"} onClick={a.onPress} isLoading={a.pending}>
						{a.label}
					</Button>
				)
			)}
		</div>
	);
}

const ACK_PATH: Partial<Record<EngSignal["kind"], (id: string) => string>> = {
	problem: (id) => `/api/telemetry/problems/${encodeURIComponent(id)}/acknowledge`,
	incident: (id) => `/api/alerting/incidents/${encodeURIComponent(id)}/acknowledge`,
};

function useAcknowledge(onDone: () => void) {
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const run = async (signal: EngSignal) => {
		const path = ACK_PATH[signal.kind]?.(signal.id);
		if (!path) return;
		setPending(true);
		setError(null);
		try {
			const response = await fetch(path, { method: "POST", headers: getRequestHeaders({ "Content-Type": "application/json" }), body: "{}" });
			if (!response.ok) {
				let body: { err?: string } = {};
				try {
					body = (await response.json()) as { err?: string };
				} catch {
					body = {};
				}
				throw new Error(body.err || getMessage().ENG_CC_ACK_FAILED);
			}
			onDone();
		} catch (err) {
			setError(err instanceof Error ? err.message : getMessage().ENG_CC_ACK_FAILED);
		} finally {
			setPending(false);
		}
	};
	return { run, pending, error };
}

function body(selection: EngSelection, ack: ReturnType<typeof useAcknowledge>): { title: string; status: EngStatus; facts: [string, ReactNode][]; actions: Action[]; note?: string } {
	const m = getMessage();
	switch (selection.kind) {
		case "service": {
			const s = selection.row;
			return {
				title: s.service,
				status: s.status,
				facts: [
					[m.ENG_CC_COL_ENVIRONMENT, s.environment],
					[m.ENG_CC_COL_THROUGHPUT, m.ENG_CC_PER_SECOND(fmtRate(s.perSecond))],
					[m.ENG_CC_COL_REQUESTS, fmtCount(s.requests)],
					[m.ENG_CC_COL_ERRORS, fmtPct(s.errorRate, 2)],
					[m.ENG_CC_COL_P95, fmtMs(s.p95)],
					[m.ENG_CC_COL_APDEX, s.apdex === null ? "—" : s.apdex.toFixed(2)],
					[m.ENG_CC_COL_UPTIME, s.uptime ? m.ENG_CC_UPTIME_COUNTS(s.uptime.up, s.uptime.down) : m.ENG_CC_NONE],
					[m.ENG_CC_COL_DEPLOY, s.deploy ? `${s.deploy.version} · ${when(s.deploy.at)}` : m.ENG_CC_NONE],
				],
				actions: [
					{ label: m.ENG_CC_OPEN_TRACES, href: serviceTracesHref(s.service), primary: true },
					{ label: m.ENG_CC_OPEN_LOGS, href: serviceLogsHref(s.service) },
					{ label: m.ENG_CC_OPEN_SERVICES, href: ENG_PAGES.services },
				],
			};
		}
		case "deploy": {
			const d = selection.row;
			return {
				title: `${d.service} ${d.version}`,
				status: d.errorRate > 0.05 ? "critical" : d.errorRate > 0.01 ? "warning" : "ok",
				facts: [
					[m.ENG_CC_COL_SERVICE, d.service],
					[m.ENG_CC_COL_VERSION, d.version],
					[m.ENG_CC_COL_FIRST_SEEN, when(d.at)],
					[m.ENG_CC_COL_REQUESTS, fmtCount(d.requests)],
					[m.ENG_CC_COL_ERRORS, fmtPct(d.errorRate, 2)],
				],
				actions: [
					{ label: m.ENG_CC_OPEN_RELEASES, href: releaseHref(d.service, d.version), primary: true },
					{ label: m.ENG_CC_OPEN_TRACES, href: serviceTracesHref(d.service) },
				],
			};
		}
		case "monitor": {
			const u = selection.row;
			return {
				title: u.name,
				status: u.status === "down" ? "critical" : u.status === "up" ? "ok" : "unknown",
				facts: [
					[m.ENG_CC_COL_SERVICE, u.service || m.ENG_CC_NONE],
					[m.ENG_CC_COL_STATUS, m.ENG_CC_MONITOR_STATUS[u.status]],
					[m.ENG_CC_COL_DOWN_SINCE, when(u.downSince)],
					[m.ENG_CC_COL_RESPONSE, fmtMs(u.lastResponseMs)],
					[m.ENG_CC_COL_UPTIME_24H, fmtPct(u.uptime24h, 2)],
				],
				actions: [{ label: m.ENG_CC_OPEN_UPTIME, href: monitorHref(u.id), primary: true }],
			};
		}
		case "log": {
			const l = selection.row;
			const trace = traceRecordHref(l.spanId, l.traceId);
			return {
				title: l.service || m.ENG_CC_UNKNOWN_SERVICE,
				status: l.level === "error" ? "critical" : "warning",
				facts: [
					[m.ENG_CC_COL_TIME, when(l.at)],
					[m.ENG_CC_COL_LEVEL, l.levelText || m.ENG_CC_LOG_LEVEL_LABEL[l.level]],
					[m.ENG_CC_COL_MESSAGE, <span key="msg" className="font-mono text-xs">{l.message}</span>],
					[m.ENG_CC_COL_TRACE, l.traceId || m.ENG_CC_NONE],
				],
				actions: [
					{ label: m.ENG_CC_OPEN_IN_LOGS, href: logRecordHref(l.id), primary: true },
					...(trace ? [{ label: m.ENG_CC_OPEN_TRACE, href: trace }] : []),
					...(l.service ? [{ label: m.ENG_CC_OPEN_SERVICE_LOGS, href: serviceLogsHref(l.service) }] : []),
				],
				note: m.ENG_CC_LOG_MASKED,
			};
		}
		case "endpoint": {
			const e = selection.row;
			return {
				title: e.operation,
				status: e.errorRate > 0.05 ? "critical" : e.errorRate > 0.01 ? "warning" : "ok",
				facts: [
					[m.ENG_CC_COL_SERVICE, e.service],
					[m.ENG_CC_COL_REQUESTS, fmtCount(e.requests)],
					[m.ENG_CC_COL_ERRORS, fmtPct(e.errorRate, 2)],
					[m.ENG_CC_COL_P95, fmtMs(e.p95)],
					[m.ENG_CC_COL_P99, fmtMs(e.p99)],
				],
				actions: [
					{ label: m.ENG_CC_OPEN_TRACES, href: operationTracesHref(e.service, e.operation), primary: true },
					{ label: m.ENG_CC_OPEN_SERVICE_TRACES, href: serviceTracesHref(e.service) },
				],
			};
		}
		case "host": {
			const h = selection.row;
			return {
				title: h.name,
				status: h.status,
				facts: [
					[m.ENG_CC_COL_CPU, fmtPct(h.cpu, 0)],
					[m.ENG_CC_COL_MEMORY, fmtPct(h.memory, 0)],
					[m.ENG_CC_COL_SERVICES, h.services.join(", ") || m.ENG_CC_NONE],
				],
				actions: [{ label: m.ENG_CC_OPEN_INFRASTRUCTURE, href: hostHref(h.name), primary: true }],
			};
		}
		case "external": {
			const x = selection.row;
			return {
				title: x.host,
				status: x.errorRate > 0.05 ? "critical" : x.errorRate > 0.01 ? "warning" : "ok",
				facts: [
					[m.ENG_CC_COL_KIND, x.kind === "ai" ? m.ENG_CC_EXTERNAL_AI(x.provider || x.host) : m.ENG_CC_EXTERNAL_API],
					[m.ENG_CC_COL_CALLS, fmtCount(x.calls)],
					[m.ENG_CC_COL_ERRORS, fmtPct(x.errorRate, 2)],
					[m.ENG_CC_COL_P95, fmtMs(x.p95)],
					[m.ENG_CC_COL_SERVICES, x.services.join(", ") || m.ENG_CC_NONE],
				],
				// SHIELD: drill-down (E8) — that host's detail, not the list.
				actions: [{ label: m.ENG_CC_OPEN_EXTERNAL_APIS, href: `${ENG_PAGES.externalApis}?${new URLSearchParams({ host: x.host }).toString()}`, primary: true }],
			};
		}
		case "signal": {
			const s = selection.row;
			const actions: Action[] = [];
			if (s.actions.includes("acknowledge")) actions.push({ label: m.ENG_CC_ACKNOWLEDGE, onPress: () => void ack.run(s), primary: true, pending: ack.pending });
			if (s.href) actions.push({ label: m.ENG_CC_OPEN_RECORD(m.ENG_CC_SIGNAL_KIND[s.kind]), href: s.href });
			if (s.service) actions.push({ label: m.ENG_CC_OPEN_TRACES, href: serviceTracesHref(s.service) });
			return {
				title: s.title,
				status: s.severity === "critical" ? "critical" : s.severity === "warning" ? "warning" : "unknown",
				facts: [
					[m.ENG_CC_COL_KIND, m.ENG_CC_SIGNAL_KIND[s.kind]],
					[m.ENG_CC_COL_SEVERITY, m.ENG_CC_SEVERITY[s.severity]],
					[m.ENG_CC_COL_SERVICE, s.service || m.ENG_CC_NONE],
					[m.ENG_CC_COL_WHEN, when(s.at)],
					[m.ENG_CC_COL_DETAIL, m.ENG_CC_SIGNAL_DETAIL(s.kind, s.detail) || m.ENG_CC_NONE],
					[m.ENG_CC_COL_STATUS, s.acknowledged ? m.ENG_CC_ACKNOWLEDGED : m.ENG_CC_OPEN],
				],
				actions,
			};
		}
		case "repo": {
			const r = selection.row;
			const url = repoSecurityUrl(r.repoKey);
			return {
				title: r.repoKey,
				status: r.status,
				facts: [
					[m.ENG_CC_COL_CRITICAL_HIGH, r.criticalHigh === null ? m.ENG_CC_UNKNOWN : String(r.criticalHigh)],
					[m.ENG_CC_COL_SECRET_SCANNING, m.ENG_CC_SECRET_SCANNING[r.secretScanning]],
					[m.ENG_CC_COL_CODE_SCANNING, r.codeScanning ? m.ENG_CC_CODE_SCANNING(r.codeScanning.analyses, when(r.codeScanning.lastAnalysisAt)) : m.ENG_CC_UNKNOWN],
					[m.ENG_CC_COL_BRANCH_PROTECTION, r.branchProtected === null ? m.ENG_CC_UNKNOWN : r.branchProtected ? m.ENG_CC_YES : m.ENG_CC_NO],
					[m.ENG_CC_COL_OWNERS, r.codeowners === null ? m.ENG_CC_UNKNOWN : r.codeowners ? m.ENG_CC_CODEOWNERS_PRESENT : m.ENG_CC_CODEOWNERS_MISSING],
					[m.ENG_CC_COL_READ_AT, r.readError ? m.ENG_CC_READ_FAILED(r.readError) : when(r.readAt)],
				],
				actions: [
					...(url ? [{ label: m.ENG_CC_OPEN_GITHUB, href: url, external: true, primary: true }] : []),
					{ label: m.ENG_CC_OPEN_AI_CODE, href: `${ENG_PAGES.aiCode}?${new URLSearchParams({ repo: r.repoKey }).toString()}` },
				],
				note: m.ENG_CC_ASSIGN_NOTE,
			};
		}
		case "finding": {
			const f = selection.row;
			return {
				title: f.title || f.driver,
				status: f.severity === "high" ? "critical" : f.severity === "medium" ? "warning" : "unknown",
				facts: [
					[m.ENG_CC_COL_REPOSITORY, f.repoKey],
					[m.ENG_CC_COL_FILE, `${f.filePath}${f.line ? `:${f.line}` : ""}`],
					[m.ENG_CC_COL_DRIVER, f.driver],
					[m.ENG_CC_COL_SEVERITY, f.severity],
					[m.ENG_CC_COL_COMMITTED, when(f.committedAt)],
				],
				actions: [{ label: m.ENG_CC_OPEN_AI_CODE, href: `${ENG_PAGES.aiCode}?${new URLSearchParams({ repo: f.repoKey, driver: f.driver }).toString()}#ai-code-findings`, primary: true }],
			};
		}
	}
}

export default function DetailPanel({ selection, onClose, onChanged }: { selection: EngSelection | null; onClose: () => void; onChanged: () => void }) {
	const m = getMessage();
	const ack = useAcknowledge(() => {
		onChanged();
		onClose();
	});
	if (!selection) return null;
	const view = body(selection, ack);
	return (
		<SlideoutMenu isOpen isDismissable onOpenChange={(open) => (open ? undefined : onClose())} className="max-w-md" dialogClassName="gap-4" aria-label={view.title}>
			<SlideoutMenu.Header onClose={onClose} closeLabel={m.ENG_CC_CLOSE_PANEL} className="pr-12">
				<div className="flex items-center gap-2">
					<StatusBar status={view.status} />
					<h2 className="truncate text-md font-semibold text-text-primary">{view.title}</h2>
				</div>
				<Badge type="pill-color" color="gray" size="sm" className="mt-2">
					{m.ENG_CC_SELECTION_KIND[selection.kind]}
				</Badge>
			</SlideoutMenu.Header>
			<SlideoutMenu.Content className="gap-4 pb-6">
				<Facts rows={view.facts} />
				{view.note ? <p className="text-xs text-tertiary">{view.note}</p> : null}
				{ack.error ? (
					<p role="alert" className="text-sm text-error-primary">
						{ack.error}
					</p>
				) : null}
			</SlideoutMenu.Content>
			<SlideoutMenu.Footer>
				<Actions items={view.actions} />
			</SlideoutMenu.Footer>
		</SlideoutMenu>
	);
}
