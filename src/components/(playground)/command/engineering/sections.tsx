"use client";

import type { Key, ReactNode } from "react";
import { Area, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Table } from "@/components/application/table/table";
import { Badge } from "@/components/base/badges/badges";
import { ButtonGroup, ButtonGroupItem } from "@/components/base/button-group/button-group";
import { Select } from "@/components/base/select/select";
import { fmtCount, fmtMs, fmtPct, fmtRate } from "@/components/(playground)/apm/format";
import getMessage from "@/constants/messages";
import {
	ENG_LOG_LEVELS,
	type EngCodeSummary,
	type EngLogLevel,
	type EngLogs,
	type EngNowSummary,
	type EngSection,
	type EngSignal,
	type EngStatus,
} from "@/lib/command/engineering/shared";
import { ENG_PAGES, formatUsd, type QuestionAnswer } from "@/lib/command/engineering/view";
import { LOGS_PATH, LOGS_TRACES_PATH } from "@/lib/platform/logs/links";
import { encodeClauses } from "@/lib/platform/filter-query/state";
import { useRouter } from "next/navigation";
import type { CommandPoll } from "../use-command-poll";
import type { EngSelection } from "./detail-panel";
import { Denied, Empty, ErrorNote, Figure, Loading, MUTED, NUM, PartialNote, SectionFrame, ShareBar, StatusBar, SubHead, clock, when } from "./parts";

// SHIELD: Engineering command center — the six sections, one per question,
// each with its answer in one line, its figures, and rows that open the side
// panel. Dense, calm tables (Untitled UI) with the status as a color bar.

type Select_ = (selection: EngSelection) => void;

const SECTION_IDS: Record<EngSection, string> = {
	health: "eng-health",
	logs: "eng-logs",
	performance: "eng-performance",
	risks: "eng-risks",
	code: "eng-code",
	cost: "eng-cost",
};
export const sectionAnchor = (section: EngSection) => `#${SECTION_IDS[section]}`;

const tone = (rate: number): EngStatus => (rate > 0.05 ? "critical" : rate > 0.01 ? "warning" : "ok");

// ------------------------------------------------------------------ table

type Column<T> = { id: string; label: string; render: (row: T) => ReactNode; rowHeader?: boolean; numeric?: boolean; className?: string };

/** A dense Untitled UI table whose rows open the side panel. */
export function DataTable<T>({ label, columns, rows, rowKey, onSelect }: { label: string; columns: Column<T>[]; rows: T[]; rowKey: (row: T) => string; onSelect: (row: T) => void }) {
	const byKey = new Map(rows.map((row) => [rowKey(row), row]));
	return (
		<div className="overflow-hidden rounded-lg border border-border-secondary">
			<Table aria-label={label} size="sm" onRowAction={(key: Key) => {
				const row = byKey.get(String(key));
				if (row) onSelect(row);
			}}>
				<Table.Header>
					{columns.map((c) => (
						<Table.Head key={c.id} id={c.id} label={c.label} isRowHeader={c.rowHeader} className={c.numeric ? "px-3 text-right [&>div]:justify-end" : "px-3"} />
					))}
				</Table.Header>
				<Table.Body>
					{rows.map((row) => (
						<Table.Row key={rowKey(row)} id={rowKey(row)} className="h-10 cursor-pointer">
							{columns.map((c) => (
								<Table.Cell key={c.id} className={`px-3 py-2 text-xs ${c.numeric ? "text-right tabular-nums" : ""} ${c.className ?? ""}`}>
									{c.render(row)}
								</Table.Cell>
							))}
						</Table.Row>
					))}
				</Table.Body>
			</Table>
		</div>
	);
}

/** Loading, error and denied, the same in every section. */
function PollState<T>({ poll, section, children }: { poll: CommandPoll<T>; section: EngSection; children: (data: T) => ReactNode }) {
	const m = getMessage();
	if (poll.status === "denied") return <Denied text={poll.error || m.ENG_CC_SECTION_DENIED} />;
	if (poll.status === "locked") return <Denied text={poll.error || m.ENG_CC_SECTION_LOCKED} />;
	if (!poll.data) {
		if (poll.status === "error") return <ErrorNote message={poll.error || m.ENG_CC_ERROR_LOAD_FAILED} onRetry={poll.refresh} />;
		return <Loading label={m.ENG_CC_LOADING_SECTION[section]} />;
	}
	return (
		<>
			{poll.status === "error" && poll.error ? <p className="mb-2 text-xs text-warning-primary">{m.ENG_CC_STALE(poll.error)}</p> : null}
			{children(poll.data)}
		</>
	);
}

function sectionProps(section: EngSection, answer: QuestionAnswer) {
	const m = getMessage();
	return {
		id: SECTION_IDS[section],
		index: (["health", "logs", "performance", "risks", "code", "cost"] as const).indexOf(section) + 1,
		question: m.ENG_CC_QUESTION[section],
		answer: m.ENG_CC_ANSWER(section, answer.state, answer.figures),
		status: answer.status,
	};
}

// ------------------------------------------------------------------ 1 health

export function HealthSection({ poll, answer, onSelect }: { poll: CommandPoll<EngNowSummary>; answer: QuestionAnswer; onSelect: Select_ }) {
	const m = getMessage();
	return (
		<SectionFrame {...sectionProps("health", answer)} action={{ label: m.ENG_CC_OPEN_SERVICES, href: ENG_PAGES.services }}>
			<PollState poll={poll} section="health">
				{(data) => {
					if (!data.health) return <Denied text={m.ENG_CC_SECTION_DENIED} />;
					const { services, totals, deploys, monitors } = data.health;
					const down = monitors.filter((u) => u.status === "down").length;
					return (
						<div className="flex flex-col gap-4">
							<div className="flex flex-wrap gap-x-8 gap-y-3">
								<Figure href={ENG_PAGES.services} label={m.ENG_CC_FIG_SERVICES} value={fmtCount(totals.services)} />
								<Figure href={ENG_PAGES.services} label={m.ENG_CC_FIG_THROUGHPUT} value={m.ENG_CC_PER_SECOND(fmtRate(totals.perSecond))} />
								<Figure href={`${LOGS_TRACES_PATH}?${new URLSearchParams({ fq: encodeClauses([{ scope: "field", key: "status", op: "is", values: ["Error", "STATUS_CODE_ERROR"] }]) }).toString()}`} label={m.ENG_CC_FIG_ERROR_RATE} value={fmtPct(totals.errorRate, 2)} tone={tone(totals.errorRate)} />
								<Figure href={ENG_PAGES.services} label={m.ENG_CC_FIG_P95} value={fmtMs(totals.p95)} />
								<Figure href={ENG_PAGES.uptime} label={m.ENG_CC_FIG_CHECKS_DOWN} value={monitors.length ? `${down}/${monitors.length}` : "—"} tone={down ? "critical" : monitors.length ? "ok" : undefined} />
							</div>
							{services.length ? (
								<DataTable
									label={m.ENG_CC_TABLE_SERVICES}
									rows={services}
									rowKey={(s) => s.service}
									onSelect={(row) => onSelect({ kind: "service", row })}
									columns={[
										{ id: "service", label: m.ENG_CC_COL_SERVICE, rowHeader: true, render: (s) => <span className="flex items-center gap-2"><StatusBar status={s.status} /><span className="truncate font-medium text-text-primary">{s.service}</span></span> },
										{ id: "rate", label: m.ENG_CC_COL_THROUGHPUT, numeric: true, render: (s) => <span className={NUM}>{fmtRate(s.perSecond)}</span> },
										{ id: "errors", label: m.ENG_CC_COL_ERRORS, numeric: true, render: (s) => <span className={NUM}>{fmtPct(s.errorRate, 2)}</span> },
										{ id: "p95", label: m.ENG_CC_COL_P95, numeric: true, render: (s) => <span className={NUM}>{fmtMs(s.p95)}</span> },
										{ id: "apdex", label: m.ENG_CC_COL_APDEX, numeric: true, render: (s) => (s.apdex === null ? "—" : s.apdex.toFixed(2)) },
										{ id: "uptime", label: m.ENG_CC_COL_UPTIME, render: (s) => (s.uptime ? m.ENG_CC_UPTIME_COUNTS(s.uptime.up, s.uptime.down) : <span className={MUTED}>{m.ENG_CC_NONE}</span>) },
										{ id: "deploy", label: m.ENG_CC_COL_DEPLOY, render: (s) => (s.deploy ? <span className="font-mono">{s.deploy.version}</span> : <span className={MUTED}>{m.ENG_CC_NONE}</span>) },
									]}
								/>
							) : (
								<Empty text={m.ENG_CC_EMPTY_SERVICES} action={{ label: m.ENG_CC_SETUP_ACTION, href: ENG_PAGES.setup }} />
							)}
							<div className="grid gap-4 lg:grid-cols-2">
								<div>
									<SubHead>{m.ENG_CC_SUB_DEPLOYS}</SubHead>
									{deploys.length ? (
										<ul className="divide-y divide-border-secondary rounded-lg border border-border-secondary">
											{deploys.map((d) => (
												<li key={`${d.service}/${d.version}`}>
													<button type="button" onClick={() => onSelect({ kind: "deploy", row: d })} className="flex w-full items-center gap-3 px-3 py-2 text-left text-xs hover:bg-bg-secondary">
														<StatusBar status={tone(d.errorRate)} />
														<span className="min-w-0 flex-1 truncate text-text-primary">{d.service}</span>
														<span className="font-mono text-tertiary">{d.version}</span>
														<span className="tabular-nums text-tertiary">{when(d.at)}</span>
													</button>
												</li>
											))}
										</ul>
									) : (
										<p className={MUTED}>{m.ENG_CC_EMPTY_DEPLOYS}</p>
									)}
								</div>
								<div>
									<SubHead>{m.ENG_CC_SUB_UPTIME}</SubHead>
									{monitors.length ? (
										<ul className="divide-y divide-border-secondary rounded-lg border border-border-secondary">
											{[...monitors].sort((a, b) => Number(b.status === "down") - Number(a.status === "down")).slice(0, 8).map((u) => (
												<li key={u.id}>
													<button type="button" onClick={() => onSelect({ kind: "monitor", row: u })} className="flex w-full items-center gap-3 px-3 py-2 text-left text-xs hover:bg-bg-secondary">
														<StatusBar status={u.status === "down" ? "critical" : u.status === "up" ? "ok" : "unknown"} />
														<span className="min-w-0 flex-1 truncate text-text-primary">{u.name}</span>
														<span className="tabular-nums text-tertiary">{fmtPct(u.uptime24h, 2)}</span>
														<span className="tabular-nums text-tertiary">{fmtMs(u.lastResponseMs)}</span>
													</button>
												</li>
											))}
										</ul>
									) : (
										<Empty text={m.ENG_CC_EMPTY_UPTIME} action={{ label: m.ENG_CC_ADD_CHECK, href: ENG_PAGES.uptime }} />
									)}
								</div>
							</div>
							<PartialNote names={data.partial.filter((p) => ["services", "deploys", "uptime"].includes(p))} />
						</div>
					);
				}}
			</PollState>
		</SectionFrame>
	);
}

// ------------------------------------------------------------------ 2 logs

export function LogsSection({
	poll,
	answer,
	level,
	onLevel,
	service,
	onService,
	services,
	onSelect,
}: {
	poll: CommandPoll<EngLogs>;
	answer: QuestionAnswer;
	level: EngLogLevel;
	onLevel: (level: EngLogLevel) => void;
	service: string | null;
	onService: (service: string | null) => void;
	services: string[];
	onSelect: Select_;
}) {
	const m = getMessage();
	const ALL = "__all__";
	const items = [{ id: ALL, label: m.ENG_CC_ALL_SERVICES }, ...services.map((s) => ({ id: s, label: s }))];
	return (
		<SectionFrame {...sectionProps("logs", answer)} action={{ label: m.ENG_CC_OPEN_LOGS, href: LOGS_PATH }}>
			<div className="mb-3 flex flex-wrap items-end gap-3">
				<ButtonGroup size="sm" selectionMode="single" disallowEmptySelection selectedKeys={[level]} onSelectionChange={(keys) => {
					const next = [...keys][0];
					if (next === "error" || next === "warning") onLevel(next);
				}} aria-label={m.ENG_CC_LOG_LEVEL}>
					{ENG_LOG_LEVELS.map((l) => (
						<ButtonGroupItem key={l} id={l}>
							{m.ENG_CC_LOG_LEVEL_FILTER[l]}
						</ButtonGroupItem>
					))}
				</ButtonGroup>
				<div className="w-56">
					<Select size="sm" aria-label={m.ENG_CC_LOG_SERVICE} placeholder={m.ENG_CC_ALL_SERVICES} items={items} selectedKey={service ?? ALL} onSelectionChange={(key) => onService(key === ALL || key === null ? null : String(key))}>
						{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
					</Select>
				</div>
				<span className={`${MUTED} ml-auto`}>{m.ENG_CC_LOGS_LIVE}</span>
			</div>
			<PollState poll={poll} section="logs">
				{(data) =>
					data.items.length ? (
						<>
							<DataTable
								label={m.ENG_CC_TABLE_LOGS}
								rows={data.items}
								rowKey={(l) => l.id}
								onSelect={(row) => onSelect({ kind: "log", row })}
								columns={[
									{ id: "time", label: m.ENG_CC_COL_TIME, render: (l) => <span className="tabular-nums whitespace-nowrap">{clock(l.at)}</span> },
									{ id: "level", label: m.ENG_CC_COL_LEVEL, render: (l) => <Badge type="pill-color" size="sm" color={l.level === "error" ? "error" : "warning"}>{m.ENG_CC_LOG_LEVEL_LABEL[l.level]}</Badge> },
									{ id: "service", label: m.ENG_CC_COL_SERVICE, render: (l) => <span className="text-text-primary">{l.service || "—"}</span> },
									{ id: "message", label: m.ENG_CC_COL_MESSAGE, rowHeader: true, className: "max-w-0 w-1/2", render: (l) => <span className="block truncate font-mono text-text-secondary">{l.message}</span> },
								]}
							/>
							{data.truncated ? <p className={`${MUTED} mt-2`}>{m.ENG_CC_LOGS_TRUNCATED}</p> : null}
						</>
					) : (
						<Empty text={m.ENG_CC_EMPTY_LOGS(m.ENG_CC_LOG_LEVEL_FILTER[data.level])} />
					)
				}
			</PollState>
		</SectionFrame>
	);
}

// ------------------------------------------------------------------ 3 performance

function Trend({ series }: { series: EngNowSummary["performance"] extends infer P ? (P extends { series: infer S } ? S : never) : never }) {
	const m = getMessage();
	const router = useRouter();
	if (!series.length) return <p className={MUTED}>{m.ENG_CC_EMPTY_TREND}</p>;
	return (
		<div className="h-40 w-full" role="img" aria-label={m.ENG_CC_TREND_LABEL}>
			<ResponsiveContainer width="100%" height="100%">
				{/* SHIELD: drill-down (E9) — a point opens every trace in its bucket. */}
				<ComposedChart
					data={series}
					margin={{ top: 4, right: 8, bottom: 0, left: 0 }}
					className="cursor-pointer"
					onClick={(state) => {
						const i = Number((state as { activeTooltipIndex?: number | string } | null)?.activeTooltipIndex);
						const p = Number.isInteger(i) ? series[i] : undefined;
						if (!p) return;
						const next = series[i + 1]?.at ?? p.at + (i > 0 ? p.at - series[i - 1].at : 60_000);
						router.push(`${LOGS_TRACES_PATH}?${new URLSearchParams({ tr: "CUSTOM", ts: new Date(p.at).toISOString(), te: new Date(next).toISOString() }).toString()}`);
					}}
				>
					<XAxis dataKey="at" type="number" domain={["dataMin", "dataMax"]} tickFormatter={(v: number) => new Date(v).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })} tick={{ fontSize: 10 }} stroke="currentColor" className="text-quaternary" />
					<YAxis yAxisId="ms" tickFormatter={(v: number) => fmtMs(v)} tick={{ fontSize: 10 }} width={52} stroke="currentColor" className="text-quaternary" />
					<YAxis yAxisId="req" orientation="right" hide />
					<Tooltip labelFormatter={(v) => when(Number(v))} formatter={(value, name) => (name === "p95" ? [fmtMs(Number(value)), m.ENG_CC_COL_P95] : [fmtCount(Number(value)), name === "errors" ? m.ENG_CC_COL_ERRORS : m.ENG_CC_COL_REQUESTS])} />
					<Area yAxisId="req" dataKey="requests" type="monotone" stroke="none" fill="var(--color-bg-brand-secondary, #fde4cc)" isAnimationActive={false} />
					<Area yAxisId="req" dataKey="errors" type="monotone" stroke="none" fill="var(--color-bg-error-secondary, #fecdca)" isAnimationActive={false} />
					<Line yAxisId="ms" dataKey="p95" type="monotone" dot={false} strokeWidth={1.5} stroke="var(--color-fg-brand-primary, #f36c06)" isAnimationActive={false} />
				</ComposedChart>
			</ResponsiveContainer>
		</div>
	);
}

export function PerformanceSection({ poll, answer, onSelect }: { poll: CommandPoll<EngNowSummary>; answer: QuestionAnswer; onSelect: Select_ }) {
	const m = getMessage();
	return (
		<SectionFrame {...sectionProps("performance", answer)} action={{ label: m.ENG_CC_OPEN_INFRASTRUCTURE, href: ENG_PAGES.infrastructure }}>
			<PollState poll={poll} section="performance">
				{(data) => {
					if (!data.performance) return <Denied text={m.ENG_CC_SECTION_DENIED} />;
					const { series, endpoints, hosts, externalApis } = data.performance;
					return (
						<div className="flex flex-col gap-5">
							<div>
								<SubHead>{m.ENG_CC_SUB_TREND}</SubHead>
								<Trend series={series} />
							</div>
							<div>
								<SubHead>{m.ENG_CC_SUB_SLOWEST}</SubHead>
								{endpoints.length ? (
									<DataTable
										label={m.ENG_CC_SUB_SLOWEST}
										rows={endpoints}
										rowKey={(e) => `${e.service}\u0000${e.operation}`}
										onSelect={(row) => onSelect({ kind: "endpoint", row })}
										columns={[
											{ id: "operation", label: m.ENG_CC_COL_ENDPOINT, rowHeader: true, className: "max-w-0 w-2/5", render: (e) => <span className="block truncate font-mono text-text-primary">{e.operation}</span> },
											{ id: "service", label: m.ENG_CC_COL_SERVICE, render: (e) => e.service },
											{ id: "p95", label: m.ENG_CC_COL_P95, numeric: true, render: (e) => <span className={NUM}>{fmtMs(e.p95)}</span> },
											{ id: "p99", label: m.ENG_CC_COL_P99, numeric: true, render: (e) => fmtMs(e.p99) },
											{ id: "requests", label: m.ENG_CC_COL_REQUESTS, numeric: true, render: (e) => fmtCount(e.requests) },
											{ id: "errors", label: m.ENG_CC_COL_ERRORS, numeric: true, render: (e) => fmtPct(e.errorRate, 2) },
										]}
									/>
								) : (
									<p className={MUTED}>{m.ENG_CC_EMPTY_ENDPOINTS}</p>
								)}
							</div>
							<div className="grid gap-5 lg:grid-cols-2">
								<div>
									<SubHead>{m.ENG_CC_SUB_HOSTS}</SubHead>
									{hosts.length ? (
										<ul className="divide-y divide-border-secondary rounded-lg border border-border-secondary">
											{hosts.map((h) => (
												<li key={h.name}>
													<button type="button" onClick={() => onSelect({ kind: "host", row: h })} className="flex w-full flex-wrap items-center gap-3 px-3 py-2 text-left text-xs hover:bg-bg-secondary">
														<StatusBar status={h.status} />
														<span className="min-w-0 flex-1 truncate text-text-primary">{h.name}</span>
														<span className="flex items-center gap-1 text-tertiary">{m.ENG_CC_COL_CPU}<ShareBar value={h.cpu} status={h.status} /></span>
														<span className="flex items-center gap-1 text-tertiary">{m.ENG_CC_COL_MEMORY}<ShareBar value={h.memory} status={h.status} /></span>
													</button>
												</li>
											))}
										</ul>
									) : (
										<Empty text={m.ENG_CC_EMPTY_HOSTS} action={{ label: m.ENG_CC_SETUP_ACTION, href: ENG_PAGES.setup }} />
									)}
								</div>
								<div>
									<SubHead>{m.ENG_CC_SUB_EXTERNAL}</SubHead>
									{externalApis.length ? (
										<DataTable
											label={m.ENG_CC_SUB_EXTERNAL}
											rows={externalApis}
											rowKey={(x) => x.host}
											onSelect={(row) => onSelect({ kind: "external", row })}
											columns={[
												{ id: "host", label: m.ENG_CC_COL_HOST, rowHeader: true, render: (x) => <span className="flex items-center gap-2"><StatusBar status={tone(x.errorRate)} /><span className="truncate text-text-primary">{x.host}</span></span> },
												{ id: "calls", label: m.ENG_CC_COL_CALLS, numeric: true, render: (x) => fmtCount(x.calls) },
												{ id: "errors", label: m.ENG_CC_COL_ERRORS, numeric: true, render: (x) => fmtPct(x.errorRate, 2) },
												{ id: "p95", label: m.ENG_CC_COL_P95, numeric: true, render: (x) => fmtMs(x.p95) },
											]}
										/>
									) : (
										<p className={MUTED}>{m.ENG_CC_EMPTY_EXTERNAL}</p>
									)}
								</div>
							</div>
							<PartialNote names={data.partial.filter((p) => ["trend", "endpoints", "hosts", "external_apis"].includes(p))} />
						</div>
					);
				}}
			</PollState>
		</SectionFrame>
	);
}

// ------------------------------------------------------------------ 4 risks

const SIGNAL_COLOR: Record<EngSignal["kind"], "error" | "warning" | "gray" | "brand" | "blue" | "purple" | "orange"> = {
	problem: "error",
	incident: "orange",
	alert: "warning",
	slo: "purple",
	issue: "blue",
	uptime: "error",
	saturation: "gray",
};

export function RisksSection({ poll, answer, onSelect }: { poll: CommandPoll<EngNowSummary>; answer: QuestionAnswer; onSelect: Select_ }) {
	const m = getMessage();
	return (
		<SectionFrame {...sectionProps("risks", answer)} action={{ label: m.ENG_CC_OPEN_PROBLEMS, href: ENG_PAGES.problems }}>
			<PollState poll={poll} section="risks">
				{(data) => {
					if (!data.risks) return <Denied text={m.ENG_CC_SECTION_DENIED} />;
					const { signals, counts } = data.risks;
					return (
						<div className="flex flex-col gap-3">
							<ul className="flex flex-wrap gap-2" aria-label={m.ENG_CC_RISK_COUNTS}>
								{(Object.keys(counts) as (keyof typeof counts)[]).map((key) => (
									<li key={key}>
										<Badge type="pill-color" size="sm" color={counts[key] ? "warning" : "gray"}>
											{m.ENG_CC_RISK_COUNT(key, counts[key])}
										</Badge>
									</li>
								))}
							</ul>
							{signals.length ? (
								<DataTable
									label={m.ENG_CC_TABLE_RISKS}
									rows={signals}
									rowKey={(s) => `${s.kind}:${s.id}`}
									onSelect={(row) => onSelect({ kind: "signal", row })}
									columns={[
										{ id: "title", label: m.ENG_CC_COL_SIGNAL, rowHeader: true, className: "max-w-0 w-2/5", render: (s) => <span className="flex items-center gap-2"><StatusBar status={s.severity === "critical" ? "critical" : s.severity === "warning" ? "warning" : "unknown"} /><span className="truncate text-text-primary">{s.title}</span></span> },
										{ id: "kind", label: m.ENG_CC_COL_KIND, render: (s) => <Badge type="pill-color" size="sm" color={SIGNAL_COLOR[s.kind]}>{m.ENG_CC_SIGNAL_KIND[s.kind]}</Badge> },
										{ id: "service", label: m.ENG_CC_COL_SERVICE, render: (s) => s.service || "—" },
										{ id: "detail", label: m.ENG_CC_COL_DETAIL, render: (s) => m.ENG_CC_SIGNAL_DETAIL(s.kind, s.detail) || "—" },
										{ id: "when", label: m.ENG_CC_COL_WHEN, render: (s) => <span className="tabular-nums whitespace-nowrap">{when(s.at)}</span> },
										{ id: "state", label: m.ENG_CC_COL_STATUS, render: (s) => (s.acknowledged ? <span className={MUTED}>{m.ENG_CC_ACKNOWLEDGED}</span> : m.ENG_CC_OPEN) },
									]}
								/>
							) : (
								<Empty text={m.ENG_CC_EMPTY_RISKS} />
							)}
							<PartialNote names={data.partial.filter((p) => ["problems", "incidents", "alerts", "slos", "issues"].includes(p))} />
						</div>
					);
				}}
			</PollState>
		</SectionFrame>
	);
}

// ------------------------------------------------------------------ 5 code

export function CodeSection({ poll, answer, onSelect }: { poll: CommandPoll<EngCodeSummary>; answer: QuestionAnswer; onSelect: Select_ }) {
	const m = getMessage();
	return (
		<SectionFrame {...sectionProps("code", answer)} action={{ label: m.ENG_CC_OPEN_AI_CODE, href: ENG_PAGES.aiCode }}>
			<PollState poll={poll} section="code">
				{(data) => {
					if (!data.code) return <Denied text={m.ENG_CC_CODE_DENIED} />;
					const { repos, totals } = data.code;
					if (!repos.length) return <Empty text={m.ENG_CC_EMPTY_REPOS} action={{ label: m.ENG_CC_CONNECT_REPO, href: ENG_PAGES.aiCode }} />;
					return (
						<div className="flex flex-col gap-3">
							<div className="flex flex-wrap gap-x-8 gap-y-3">
								<Figure href={ENG_PAGES.aiCode} label={m.ENG_CC_FIG_REPOS} value={fmtCount(totals.repos)} />
								<Figure href={ENG_PAGES.aiCode} label={m.ENG_CC_FIG_CRITICAL_HIGH} value={fmtCount(totals.criticalHigh)} tone={totals.criticalHigh ? "critical" : "ok"} />
								<Figure href={ENG_PAGES.aiCode} label={m.ENG_CC_FIG_NO_SECRET_SCANNING} value={fmtCount(totals.withoutSecretScanning)} tone={totals.withoutSecretScanning ? "warning" : "ok"} />
							</div>
							<DataTable
								label={m.ENG_CC_TABLE_REPOS}
								rows={repos}
								rowKey={(r) => r.repoKey}
								onSelect={(row) => onSelect({ kind: "repo", row })}
								columns={[
									{ id: "repo", label: m.ENG_CC_COL_REPOSITORY, rowHeader: true, render: (r) => <span className="flex items-center gap-2"><StatusBar status={r.status} /><span className="truncate font-medium text-text-primary">{r.repoKey}</span></span> },
									{ id: "deps", label: m.ENG_CC_COL_CRITICAL_HIGH, numeric: true, render: (r) => (r.criticalHigh === null ? "—" : <span className={NUM}>{r.criticalHigh}</span>) },
									{ id: "secrets", label: m.ENG_CC_COL_SECRET_SCANNING, render: (r) => m.ENG_CC_SECRET_SCANNING[r.secretScanning] },
									{ id: "scanning", label: m.ENG_CC_COL_CODE_SCANNING, render: (r) => (r.codeScanning ? m.ENG_CC_CODE_SCANNING(r.codeScanning.analyses, when(r.codeScanning.lastAnalysisAt)) : "—") },
									{ id: "protected", label: m.ENG_CC_COL_BRANCH_PROTECTION, render: (r) => (r.branchProtected === null ? "—" : r.branchProtected ? m.ENG_CC_YES : m.ENG_CC_NO) },
								]}
							/>
							<p className={MUTED}>{m.ENG_CC_CODE_SOURCE}</p>
							<PartialNote names={data.partial.filter((p) => p === "repositories")} />
						</div>
					);
				}}
			</PollState>
		</SectionFrame>
	);
}

// ------------------------------------------------------------------ 6 cost

export function CostSection({ poll, answer, onSelect }: { poll: CommandPoll<EngCodeSummary>; answer: QuestionAnswer; onSelect: Select_ }) {
	const m = getMessage();
	return (
		<SectionFrame {...sectionProps("cost", answer)} action={{ label: m.ENG_CC_OPEN_AI_CODE, href: ENG_PAGES.aiCode }}>
			<PollState poll={poll} section="cost">
				{(data) => {
					if (!data.cost) return <Denied text={m.ENG_CC_COST_DENIED} />;
					const { aiByApp, externalApis, codeFindings } = data.cost;
					return (
						<div className="flex flex-col gap-5">
							<div className="grid gap-5 lg:grid-cols-2">
								<div>
									<SubHead trailing={<Badge type="pill-color" size="sm" color="gray">{m.ENG_CC_ESTIMATED}</Badge>}>{m.ENG_CC_SUB_AI_COST}</SubHead>
									{aiByApp === null ? (
										<Denied text={m.ENG_CC_COSTS_DENIED} />
									) : aiByApp.length ? (
										<ul className="divide-y divide-border-secondary rounded-lg border border-border-secondary text-xs">
											{aiByApp.map((a) => (
												<li key={a.app} className="flex items-center justify-between gap-3 px-3 py-2">
													<span className="truncate text-text-primary">{a.app}</span>
													<span className={NUM}>{formatUsd(a.amount)}</span>
												</li>
											))}
										</ul>
									) : (
										<p className={MUTED}>{m.ENG_CC_EMPTY_AI_COST}</p>
									)}
									<p className={`${MUTED} mt-1`}>{m.ENG_CC_AI_COST_BASIS}</p>
								</div>
								<div>
									<SubHead trailing={<Badge type="pill-color" size="sm" color="gray">{m.ENG_CC_ESTIMATED}</Badge>}>{m.ENG_CC_SUB_EXTERNAL_COST}</SubHead>
									{externalApis === null ? (
										<Denied text={m.ENG_CC_COSTS_DENIED} />
									) : externalApis.length ? (
										<ul className="divide-y divide-border-secondary rounded-lg border border-border-secondary text-xs">
											{externalApis.map((x) => (
												<li key={x.host} className="flex items-center justify-between gap-3 px-3 py-2">
													<span className="truncate text-text-primary">{x.host}</span>
													<span className="flex items-center gap-2">
														<span className={MUTED}>{m.ENG_CC_COST_BASIS[x.basis]}</span>
														<span className={NUM}>{formatUsd(x.amount)}</span>
													</span>
												</li>
											))}
										</ul>
									) : (
										<p className={MUTED}>{m.ENG_CC_EMPTY_EXTERNAL_COST}</p>
									)}
								</div>
							</div>
							<div>
								<SubHead>{m.ENG_CC_SUB_CODE_COST}</SubHead>
								{codeFindings === null ? (
									<Denied text={m.ENG_CC_CODE_DENIED} />
								) : codeFindings.length ? (
									<DataTable
										label={m.ENG_CC_SUB_CODE_COST}
										rows={codeFindings}
										rowKey={(f) => `${f.repoKey}:${f.filePath}:${f.line}:${f.driver}`}
										onSelect={(row) => onSelect({ kind: "finding", row })}
										columns={[
											{ id: "title", label: m.ENG_CC_COL_FINDING, rowHeader: true, className: "max-w-0 w-2/5", render: (f) => <span className="block truncate text-text-primary">{f.title || f.driver}</span> },
											{ id: "repo", label: m.ENG_CC_COL_REPOSITORY, render: (f) => f.repoKey },
											{ id: "file", label: m.ENG_CC_COL_FILE, className: "max-w-0 w-1/4", render: (f) => <span className="block truncate font-mono">{f.filePath}</span> },
											{ id: "severity", label: m.ENG_CC_COL_SEVERITY, render: (f) => f.severity },
										]}
									/>
								) : (
									<p className={MUTED}>{m.ENG_CC_EMPTY_CODE_COST}</p>
								)}
							</div>
							<p className={MUTED}>{m.ENG_CC_COMPUTE_NOT_HERE}</p>
							<PartialNote names={data.partial.filter((p) => ["ai_cost", "external_api_cost", "code_findings"].includes(p))} />
						</div>
					);
				}}
			</PollState>
		</SectionFrame>
	);
}
