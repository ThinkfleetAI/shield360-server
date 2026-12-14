// SHIELD: Engineering command center — what the page does with the
// summaries: the one-line answer and status of each question, and the pages
// inside Engineering a row opens. Pure and client-safe. The server decides
// what the caller may see; this only arranges what came back.

import { LOGS_PATH, LOGS_TRACES_PATH } from "@/lib/platform/logs/links";
import { worst, type EngCodeSummary, type EngLogs, type EngNowSummary, type EngSection, type EngStatus } from "@/lib/command/engineering/shared";

/** Engineering's own pages, opened from the command center. */
export const ENG_PAGES = {
	services: "/telemetry/services",
	externalApis: "/telemetry/external-apis",
	infrastructure: "/telemetry/infrastructure",
	uptime: "/telemetry/uptime",
	problems: "/telemetry/problems",
	slos: "/telemetry/slos",
	issues: "/telemetry/issues",
	alerts: "/alerts",
	releases: "/releases",
	aiCode: "/ai-code",
	setup: "/setup",
} as const;

/** One service's traces, in Engineering's trace explorer. */
export const serviceTracesHref = (service: string) => `${LOGS_TRACES_PATH}?${new URLSearchParams({ services: service }).toString()}`;
// SHIELD: drill-down — each command-center drawer opens its own record, not the list page.
/** One operation's traces (service and span name). */
export const operationTracesHref = (service: string, operation: string) => `${LOGS_TRACES_PATH}?${new URLSearchParams({ services: service, spanNames: operation }).toString()}`;
/** One release of one service, on Releases. */
export const releaseHref = (service: string, version: string) => `${ENG_PAGES.releases}?${new URLSearchParams({ app: service, release: version }).toString()}`;
/** One host's detail on Infrastructure. */
export const hostHref = (name: string) => `${ENG_PAGES.infrastructure}?${new URLSearchParams({ host: name }).toString()}`;
/** One uptime monitor, opened. */
export const monitorHref = (id: string) => `${ENG_PAGES.uptime}?${new URLSearchParams({ monitor: id }).toString()}`;
/** One service's logs, in Engineering's log explorer. */
export const serviceLogsHref = (service: string) => `${LOGS_PATH}?${new URLSearchParams({ services: service }).toString()}`;
/** One log record, open in the log explorer's side panel. */
export const logRecordHref = (id: string) => `${LOGS_PATH}?${new URLSearchParams({ selected: id }).toString()}`;
/** One span and its trace, open in the trace explorer's side panel. */
export function traceRecordHref(spanId: string, traceId: string): string | null {
	if (!spanId) return null;
	const params = new URLSearchParams({ selected: spanId });
	if (traceId) params.set("traceId", traceId);
	return `${LOGS_TRACES_PATH}?${params.toString()}`;
}

/** A repository's security alerts on GitHub (outside Shield360). Only "owner/name" keys are linked. */
export function repoSecurityUrl(repoKey: string): string | null {
	const match = /^([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})$/.exec(repoKey);
	return match ? `https://github.com/${match[1]}/${match[2]}/security` : null;
}

export type QuestionAnswer = {
	section: EngSection;
	status: EngStatus;
	/** The figures the headline is built from; null while loading, denied or unanswered. */
	figures: Record<string, number | string | null> | null;
	state: "loading" | "ready" | "denied" | "empty" | "error";
};

const ok = (section: EngSection, status: EngStatus, figures: QuestionAnswer["figures"]): QuestionAnswer => ({ section, status, figures, state: "ready" });
const pending = (section: EngSection, state: QuestionAnswer["state"]): QuestionAnswer => ({ section, status: "unknown", figures: null, state });

/** The answer to each question, worst first within each part. */
export function answers(input: {
	now: EngNowSummary | null;
	nowState: "loading" | "ready" | "error" | "denied";
	code: EngCodeSummary | null;
	codeState: "loading" | "ready" | "error" | "denied";
	logs: EngLogs | null;
	logsState: "loading" | "ready" | "error" | "denied";
}): Record<EngSection, QuestionAnswer> {
	const { now, code, logs } = input;
	const nowPending = (section: EngSection) => pending(section, input.nowState === "ready" ? "denied" : input.nowState === "loading" ? "loading" : input.nowState);
	const codePending = (section: EngSection) => pending(section, input.codeState === "ready" ? "denied" : input.codeState === "loading" ? "loading" : input.codeState);

	const health = (() => {
		if (!now?.health) return nowPending("health");
		const { totals, monitors } = now.health;
		if (!totals.services && !monitors.length) return pending("health", "empty");
		const down = monitors.filter((m) => m.status === "down").length;
		const status = worst(...now.health.services.map((s) => s.status), down ? "critical" : "ok");
		return ok("health", status, { services: totals.services, degraded: totals.degraded, errorRate: totals.errorRate, p95: totals.p95, down });
	})();

	const logAnswer = (() => {
		if (!logs) return pending("logs", input.logsState === "ready" ? "empty" : input.logsState);
		const errors = logs.items.filter((l) => l.level === "error").length;
		return ok("logs", errors ? "warning" : "ok", { records: logs.items.length, errors, truncated: logs.truncated ? 1 : 0 });
	})();

	const performance = (() => {
		if (!now?.performance) return nowPending("performance");
		const { endpoints, hosts, series } = now.performance;
		if (!series.length && !hosts.length && !endpoints.length) return pending("performance", "empty");
		const hot = hosts.filter((h) => h.status === "critical").length;
		const p95 = series.reduce<number | null>((max, p) => (p.p95 === null ? max : Math.max(max ?? 0, p.p95)), null);
		return ok("performance", worst(...hosts.map((h) => h.status)), { p95, slowest: endpoints[0]?.p95 ?? null, hosts: hosts.length, saturated: hot });
	})();

	const risks = (() => {
		if (!now?.risks) return nowPending("risks");
		const open = now.risks.signals.filter((s) => !s.acknowledged);
		const status: EngStatus = open.some((s) => s.severity === "critical") ? "critical" : open.length ? "warning" : "ok";
		return ok("risks", status, { open: open.length, critical: open.filter((s) => s.severity === "critical").length });
	})();

	const codeAnswer = (() => {
		if (!code?.code) return codePending("code");
		const { totals, repos } = code.code;
		if (!totals.repos) return pending("code", "empty");
		return ok("code", worst(...repos.map((r) => r.status)), { repos: totals.repos, criticalHigh: totals.criticalHigh, withoutSecretScanning: totals.withoutSecretScanning });
	})();

	const cost = (() => {
		if (!code?.cost) return codePending("cost");
		const ai = (code.cost.aiByApp ?? []).reduce((n, r) => n + r.amount, 0);
		const external = (code.cost.externalApis ?? []).reduce((n, r) => n + r.amount, 0);
		const findings = code.cost.codeFindings?.length ?? 0;
		if (!ai && !external && !findings) return pending("cost", "empty");
		return ok("cost", findings ? "warning" : "ok", { ai, external, findings });
	})();

	return { health, logs: logAnswer, performance, risks, code: codeAnswer, cost };
}

/** Whether the environment has sent nothing the page can show yet: the setup checklist replaces the sections. */
export function isNewEnvironment(now: EngNowSummary | null, code: EngCodeSummary | null, logs: EngLogs | null): boolean {
	if (!now) return false;
	if (now.partial.length) return false;
	const s = now.setup;
	const anyLogs = Boolean(logs?.items.length);
	const anyRepos = Boolean(code?.code?.totals.repos);
	const anyRisk = Boolean(now.risks?.signals.length);
	return !s.traces && !s.infrastructure && !s.uptime && !anyLogs && !anyRepos && !anyRisk;
}

export type SetupStep = { id: "traces" | "logs" | "infrastructure" | "uptime" | "repositories"; done: boolean; href: string };

/** The Add data checklist for a new environment, each step opening the Engineering page that sets it up. */
export function setupSteps(now: EngNowSummary | null, code: EngCodeSummary | null, logs: EngLogs | null): SetupStep[] {
	return [
		{ id: "traces", done: Boolean(now?.setup.traces), href: ENG_PAGES.setup },
		{ id: "logs", done: Boolean(logs?.items.length), href: ENG_PAGES.setup },
		{ id: "infrastructure", done: Boolean(now?.setup.infrastructure), href: ENG_PAGES.setup },
		{ id: "uptime", done: Boolean(now?.setup.uptime), href: ENG_PAGES.uptime },
		{ id: "repositories", done: Boolean(code?.code?.totals.repos), href: ENG_PAGES.aiCode },
	];
}

/** Money as the page shows it: dollars, cents under ten. */
export function formatUsd(amount: number): string {
	return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: amount < 10 ? 2 : 0 }).format(amount);
}
