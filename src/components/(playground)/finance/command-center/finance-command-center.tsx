"use client";

/**
 * SHIELD: business command centers — Finance.
 *
 * The Finance workspace's home, for finance staff: the month's spend against
 * its budget and forecast, what needs a decision now (with the decision
 * inline), and four questions answered in plain words — what the cloud, the
 * code, AI and each project cost. Every figure says whether it is billed or
 * estimated, over which window and for which scope. Actions call the routes
 * the Costs pages use (budgets, cost centers), which check permissions
 * themselves; a spending cap is offered only because budgets enforce one.
 * Links stay inside Finance.
 */

import Link from "next/link";
import { useState } from "react";
import { Landmark } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Select } from "@/components/base/select/select";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { Sparkline } from "@/components/(playground)/costs/app-costs";
import {
	AttentionQueue,
	ErrorFrame,
	FigureList,
	InlineForm,
	LoadingFrame,
	PartialNote,
	QuestionSection,
	RefreshButton,
	SetupChecklist,
	StatStrip,
	TrendText,
	formatDay,
	formatMoney,
	formatPercent,
	useOpenForm,
	type AttentionEntry,
	type StatItem,
} from "@/components/(playground)/command-center/frame/business-parts";
import { callJson, useCommandCenter } from "@/components/(playground)/command-center/frame/use-command-center";
import getMessage from "@/constants/messages";
// SHIELD: cost behind everything — Finance's figures shown as every cost figure is: amount, Billed or Estimated, and what it is made of.
import CostChip from "@/components/(playground)/cost/cost-chip";
import { moneyCostOf, type CostWindow } from "@/lib/platform/cost/entity-cost-shared";
import type { FinanceBudgetRow, FinanceCommandCenter as Data, FinanceDriver, FinanceSpike, FinanceUnowned } from "@/lib/platform/command-center/types";

const HEADER_TONE = "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300";
const MUTED = "text-stone-500 dark:text-stone-400";
const LINK_BUTTON =
	"inline-flex items-center rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm font-semibold text-stone-700 shadow-xs hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200 dark:hover:bg-stone-800";
const SPIKE_SCOPE: Record<FinanceSpike["dimension"], string> = { app: "app", model: "model", tool: "tool", team: "team", person: "person" };

function exportHref(data: Data, format: "pdf" | "csv") {
	const q = new URLSearchParams({ format, start: data.period.start, end: data.period.end, tz: data.zone });
	return `/api/finance/export?${q.toString()}`;
}

function capRules(row: FinanceBudgetRow, on: boolean) {
	const others = row.rules.filter((r) => !(r.action === "block" && r.atPercent === 100));
	return on ? [...others, { atPercent: 100, action: "block" as const }] : others.filter((r) => r.action !== "block");
}

function BudgetActions({ row, can, onDone }: { row: FinanceBudgetRow; can: boolean; onDone: () => void }) {
	const m = getMessage();
	const form = useOpenForm();
	const [amount, setAmount] = useState(String(Math.ceil(row.amount)));
	const [alertAt, setAlertAt] = useState(String(row.thresholds[0] ?? 80));
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const patch = async (body: Record<string, unknown>) => {
		setBusy(true);
		setError(null);
		const res = await callJson(`/api/budgets/${encodeURIComponent(row.id)}`, "PATCH", body);
		setBusy(false);
		if (!res.ok) return setError(res.err || m.CC_ACTION_FAILED);
		toast.success(m.CC_SAVED);
		form.close();
		onDone();
	};

	if (!can) return null;
	return (
		<div className="flex w-full flex-col gap-2">
			<div className="flex flex-wrap gap-2">
				<Button size="xs" color="secondary" onPress={() => form.toggle("amount")}>
					{m.CC_FIN_ACT_ADJUST}
				</Button>
				<Button size="xs" color="secondary" onPress={() => form.toggle("alert")}>
					{m.CC_FIN_ACT_ALERT}
				</Button>
				<Button size="xs" color={row.capped ? "tertiary" : "secondary-destructive"} isLoading={busy && !form.open} onPress={() => patch({ enforcement: { rules: capRules(row, !row.capped) } })}>
					{row.capped ? m.CC_FIN_ACT_CAP_LIFT : m.CC_FIN_ACT_CAP}
				</Button>
			</div>
			{form.open === "amount" ? (
				<InlineForm
					busy={busy}
					error={error}
					onCancel={form.close}
					onSubmit={() => {
						const v = Number(amount);
						if (!Number.isFinite(v) || v <= 0) return setError(m.CC_FIN_ACT_AMOUNT_INVALID);
						void patch({ amountUsd: v });
					}}
				>
					<Input size="sm" label={m.CC_FIN_ACT_AMOUNT} value={amount} onChange={setAmount} inputMode="decimal" />
				</InlineForm>
			) : null}
			{form.open === "alert" ? (
				<InlineForm
					busy={busy}
					error={error}
					onCancel={form.close}
					onSubmit={() => {
						const v = Number(alertAt);
						if (!Number.isInteger(v) || v < 1 || v > 1000) return setError(m.CC_FIN_ACT_PERCENT_INVALID);
						void patch({ thresholds: Array.from(new Set([v, ...row.thresholds.filter((t) => t >= 100)])) });
					}}
				>
					<Input size="sm" label={m.CC_FIN_ACT_ALERT_LABEL} value={alertAt} onChange={setAlertAt} inputMode="numeric" />
				</InlineForm>
			) : null}
			{!row.capped && !form.open ? <p className={`text-xs ${MUTED}`}>{m.CC_FIN_ACT_CAP_HINT}</p> : null}
			{error && !form.open ? <p className="text-xs text-red-700 dark:text-red-300">{error}</p> : null}
		</div>
	);
}

function SpikeActions({ spike, data, onDone }: { spike: FinanceSpike; data: Data; onDone: () => void }) {
	const m = getMessage();
	const form = useOpenForm();
	const [amount, setAmount] = useState(String(Math.max(1, Math.ceil(spike.current * 1.2))));
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const markExpected = async () => {
		setBusy(true);
		const res = await callJson("/api/finance/command-center/expected", "POST", { key: spike.key });
		setBusy(false);
		if (!res.ok) return toast.error(res.err || m.CC_ACTION_FAILED);
		toast.success(m.CC_FIN_ACT_EXPECTED_DONE);
		onDone();
	};
	const createBudget = async () => {
		const v = Number(amount);
		if (!Number.isFinite(v) || v <= 0) return setError(m.CC_FIN_ACT_AMOUNT_INVALID);
		setBusy(true);
		setError(null);
		const res = await callJson("/api/budgets", "POST", {
			name: m.CC_FIN_ACT_BUDGET_NAME(spike.name),
			scopeType: SPIKE_SCOPE[spike.dimension],
			scopeValue: spike.name,
			period: "monthly",
			basis: "charged",
			amountUsd: v,
		});
		setBusy(false);
		if (!res.ok) return setError(res.err || m.CC_ACTION_FAILED);
		toast.success(m.CC_SAVED);
		form.close();
		onDone();
	};

	return (
		<div className="flex w-full flex-col gap-2">
			<div className="flex flex-wrap gap-2">
				{data.can.markExpected ? (
					<Button size="xs" color="secondary" isLoading={busy && !form.open} onPress={markExpected}>
						{m.CC_FIN_ACT_EXPECTED}
					</Button>
				) : null}
				{data.can.manageBudgets ? (
					<Button size="xs" color="secondary" onPress={() => form.toggle("budget")}>
						{m.CC_FIN_ACT_SET_BUDGET}
					</Button>
				) : null}
			</div>
			{form.open === "budget" ? (
				<InlineForm busy={busy} error={error} onCancel={form.close} onSubmit={createBudget}>
					<Input size="sm" label={m.CC_FIN_ACT_AMOUNT} value={amount} onChange={setAmount} inputMode="decimal" />
				</InlineForm>
			) : null}
		</div>
	);
}

function AssignActions({ row, data, onDone }: { row: FinanceUnowned; data: Data; onDone: () => void }) {
	const m = getMessage();
	const form = useOpenForm();
	const [centre, setCentre] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	if (!data.can.manageCosts) return null;
	if (!data.costCentres.length) return <span className={`text-xs ${MUTED}`}>{m.CC_FIN_ATTN_UNOWNED_NO_CENTRES}</span>;
	const assign = async () => {
		if (!centre) return setError(m.CC_FIN_ACT_ASSIGN_PLACEHOLDER);
		setBusy(true);
		setError(null);
		const res = await callJson("/api/finance/chargeback/mappings", "POST", { costCentreId: centre, kind: row.kind, value: row.value });
		setBusy(false);
		if (!res.ok) return setError(res.err || m.CC_ACTION_FAILED);
		toast.success(m.CC_FIN_ACT_ASSIGNED);
		form.close();
		onDone();
	};
	return (
		<div className="flex w-full flex-col gap-2">
			<Button size="xs" color="secondary" onPress={() => form.toggle("assign")}>
				{m.CC_FIN_ACT_ASSIGN}
			</Button>
			{form.open === "assign" ? (
				<InlineForm busy={busy} error={error} onCancel={form.close} onSubmit={assign}>
					<div className="min-w-56">
						<Select
							size="sm"
							aria-label={m.CC_FIN_ACT_ASSIGN}
							placeholder={m.CC_FIN_ACT_ASSIGN_PLACEHOLDER}
							items={data.costCentres.map((c) => ({ id: c.id, label: `${c.code} · ${c.name}` }))}
							selectedKey={centre}
							onSelectionChange={(key) => setCentre(key ? String(key) : null)}
						>
							{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
						</Select>
					</div>
				</InlineForm>
			) : null}
		</div>
	);
}

function attentionOf(data: Data, refresh: () => void): AttentionEntry[] {
	const m = getMessage();
	const c = data.currency;
	const entries: AttentionEntry[] = [];
	for (const b of data.attention.budgets) {
		entries.push({
			id: `budget:${b.id}`,
			severity: b.status === "over" ? "high" : "medium",
			title: m.CC_FIN_ATTN_BUDGET(b.name, formatMoney(b.spent, c), formatMoney(b.amount, c)),
			detail: b.status === "over" ? m.CC_FIN_ATTN_BUDGET_OVER : m.CC_FIN_ATTN_BUDGET_RISK(formatMoney(b.forecast ?? b.spent, c)),
			actions: <BudgetActions row={b} can={data.can.manageBudgets} onDone={refresh} />,
			// SHIELD: drill-down — the alert opens its own budget card.
			href: `/costs?tab=budgets#budget-${encodeURIComponent(b.id)}`,
		});
	}
	for (const s of data.attention.spikes) {
		entries.push({
			id: `spike:${s.key}`,
			severity: s.ratio === null || s.ratio >= 4 ? "high" : "medium",
			title: m.CC_FIN_ATTN_SPIKE(m.CC_FIN_SPIKE_DIMENSIONS[s.dimension], s.name),
			detail: s.previous > 0 ? m.CC_FIN_ATTN_SPIKE_DETAIL(formatMoney(s.current, c), formatMoney(s.previous, c)) : m.CC_FIN_ATTN_SPIKE_NEW(formatMoney(s.current, c)),
			actions: <SpikeActions spike={s} data={data} onDone={refresh} />,
			// SHIELD: drill-down — a person's spike opens the report narrowed to that person.
			href: s.dimension === "app" ? "/costs?tab=apps" : s.dimension === "model" ? "/costs?tab=models" : s.dimension === "person" ? `/costs?${new URLSearchParams({ user: s.name }).toString()}` : "/costs",
		});
	}
	for (const u of data.attention.unowned) {
		entries.push({
			id: `unowned:${u.kind}:${u.value}`,
			severity: "medium",
			title: m.CC_FIN_ATTN_UNOWNED(`${m.CC_FIN_ATTN_UNOWNED_KIND[u.kind]} ${u.label}`, formatMoney(u.amount, c)),
			actions: <AssignActions row={u} data={data} onDone={refresh} />,
			href: "/finance/chargeback",
		});
	}
	if (data.attention.unassignedSeats > 0) {
		entries.push({ id: "seats", severity: "low", title: m.CC_FIN_ATTN_SEATS(formatMoney(data.attention.unassignedSeats, c)), detail: m.CC_FIN_ATTN_SEATS_DETAIL, href: "/costs?tab=subscriptions" });
	}
	for (const t of data.attention.unapprovedTools) {
		entries.push({ id: `tool:${t.name}`, severity: "low", title: m.CC_FIN_ATTN_TOOL(t.name, t.people), detail: m.CC_FIN_ATTN_TOOL_DETAIL, href: "/costs?tab=subscriptions" });
	}
	return entries;
}

function statsOf(data: Data): StatItem[] {
	const m = getMessage();
	const c = data.currency;
	const ai = data.ai;
	const budget = data.budget;
	const change = ai.previousTotal !== null && ai.previousTotal > 0 ? (ai.total.amount - ai.previousTotal) / ai.previousTotal : null;
	return [
		{
			id: "spend",
			label: m.CC_FIN_TILE_SPEND,
			value: formatMoney(ai.total.amount, c),
			badge: <Badge size="sm" color={ai.total.basis === "billed" ? "success" : "warning"}>{m.CC_FIN_BASIS[ai.total.basis]}</Badge>,
			caption: m.CC_FIN_TILE_SPEND_CAPTION(formatMoney(ai.billed, c), formatMoney(ai.estimated, c)),
		},
		{
			id: "forecast",
			label: m.CC_FIN_TILE_FORECAST,
			value: data.forecast ? formatMoney(data.forecast.amount, c) : "—",
			badge: <Badge size="sm">{m.CC_FIN_BASIS.forecast}</Badge>,
			caption: data.forecast ? m.CC_FIN_TILE_FORECAST_CAPTION(formatMoney(data.forecast.low, c), formatMoney(data.forecast.high, c)) : m.CC_FIN_TILE_FORECAST_NONE,
			tone: budget && data.forecast && data.forecast.amount > budget.amount ? "warning" : "default",
		},
		{
			id: "budget",
			label: m.CC_FIN_TILE_BUDGET,
			value: budget ? m.CC_FIN_TILE_BUDGET_VALUE(formatMoney(budget.spent, c), formatMoney(budget.amount, c)) : "—",
			caption: budget ? m.CC_FIN_TILE_BUDGET_CAPTION(budget.percent, m.CC_FIN_BUDGET_BASIS[budget.basis]) : m.CC_FIN_TILE_BUDGET_NONE,
			meter: budget ? budget.percent : null,
			tone: budget?.status === "over" ? "danger" : budget?.status === "at_risk" ? "warning" : "default",
		},
		{
			id: "change",
			label: m.CC_FIN_TILE_CHANGE,
			value: change === null ? "—" : `${change >= 0 ? "+" : "−"}${formatPercent(Math.abs(change))}`,
			caption: ai.previousTotal !== null ? m.CC_FIN_TILE_CHANGE_CAPTION(formatMoney(ai.previousTotal, c), formatDay(data.previousWindow.start), formatDay(data.previousWindow.end)) : m.CC_FIN_TILE_CHANGE_NONE,
			tone: change !== null && change > 0.2 ? "warning" : "default",
		},
		{
			id: "split",
			label: m.CC_FIN_TILE_SPLIT,
			value: data.cloud.connected ? m.CC_FIN_TILE_SPLIT_VALUE(formatMoney(ai.total.amount, c), formatMoney(data.cloud.infrastructure, c)) : formatMoney(ai.total.amount, c),
			caption: data.cloud.connected ? m.CC_FIN_TILE_SPLIT_CAPTION : m.CC_FIN_TILE_SPLIT_NO_CLOUD,
		},
	];
}

/** One Finance figure with its label; the plain amount when its basis is not a cost (a forecast) or it is zero. */
function Figure({ amount, basis, window, currency, source }: { amount: number; basis: string; window: CostWindow; currency: string; source?: "ai_usage" | "compute" }) {
	const cost = moneyCostOf(amount, basis, window, source);
	return cost ? <CostChip cost={cost} currency={currency} /> : <span className="tabular-nums">{formatMoney(amount, currency)}</span>;
}

/** SHIELD: drill-down (F8) — where a top driver opens: the app's priced calls, the model's detail, the team's people. */
export function driverHref(kind: "apps" | "models" | "teams", r: Pick<FinanceDriver, "key" | "label">): string | null {
	if (!r.key && !r.label) return null;
	if (kind === "apps") return r.key ? `/costs?${new URLSearchParams({ tab: "apps", app: r.key }).toString()}` : null;
	if (kind === "models") return r.key ? `/costs?${new URLSearchParams({ model: r.key }).toString()}` : null;
	return `/costs?${new URLSearchParams({ team: r.label || r.key }).toString()}`;
}

function DriverList({ rows, currency, window, kind }: { rows: FinanceDriver[]; currency: string; window: CostWindow; kind: "apps" | "models" | "teams" }) {
	const m = getMessage();
	if (!rows.length) return <p className={`text-sm ${MUTED}`}>{m.CC_FIN_DRIVERS_EMPTY}</p>;
	return (
		<FigureList
			rows={rows.map((r) => ({
				key: r.key,
				href: driverHref(kind, r),
				label: r.label || "—",
				value: <Figure amount={r.amount} basis={r.basis} window={window} currency={currency} />,
				extra: (
					<>
						{r.daily && r.daily.length > 1 ? <Sparkline values={r.daily} label={m.CC_FIN_SPARK(r.label)} /> : null}
						<TrendText trend={r.trend} />
					</>
				),
			}))}
		/>
	);
}

function Drivers({ data }: { data: Data }) {
	const m = getMessage();
	const [tab, setTab] = useState<"apps" | "models" | "teams">("apps");
	return (
		<section className="rounded-xl border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900" aria-labelledby="cc-drivers">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 id="cc-drivers" className="text-sm font-semibold text-stone-900 dark:text-stone-50">
					{m.CC_FIN_DRIVERS}
				</h2>
				<div role="tablist" className="flex gap-1">
					{(["apps", "models", "teams"] as const).map((key) => (
						<Button key={key} size="xs" color={tab === key ? "primary" : "secondary"} onPress={() => setTab(key)} aria-pressed={tab === key}>
							{m.CC_FIN_DRIVERS_TABS[key]}
						</Button>
					))}
				</div>
			</div>
			<p className={`mt-1 text-xs ${MUTED}`}>{m.CC_FIN_DRIVERS_CAPTION}</p>
			<div className="mt-3">
				<DriverList kind={tab} rows={data.drivers[tab]} currency={data.currency} window={{ start: data.period.start, end: data.period.end }} />
			</div>
		</section>
	);
}

function Questions({ data }: { data: Data }) {
	const m = getMessage();
	const c = data.currency;
	const period: CostWindow = { start: data.period.start, end: data.period.end };
	const cloud = data.cloud;
	const code = data.code;
	const ai = data.ai;
	const projects = data.projects;
	return (
		<div className="grid gap-4 lg:grid-cols-2">
			<QuestionSection
				id="cloud"
				question={m.CC_FIN_Q_CLOUD}
				href="/costs?tab=cloud"
				answer={cloud.connected && cloud.total ? m.CC_FIN_Q_CLOUD_ANSWER(formatMoney(cloud.total.amount, c)) : undefined}
				caption={cloud.connected ? m.CC_FIN_Q_CLOUD_CAPTION : undefined}
			>
				{cloud.connected ? (
					<>
						<p className="mb-2 text-sm text-stone-700 dark:text-stone-300">{m.CC_FIN_Q_CLOUD_SPLIT(formatMoney(cloud.ai, c), formatMoney(cloud.infrastructure, c))}</p>
						<FigureList rows={cloud.services.map((s) => ({ key: s.key, label: s.label, href: "/costs?tab=cloud", value: <Figure amount={s.amount} basis="billed" window={period} currency={c} /> }))} />
					</>
				) : (
					<div className="flex flex-col items-start gap-2">
						<p className={`text-sm ${MUTED}`}>{m.CC_FIN_Q_CLOUD_SETUP}</p>
						<Link href="/costs?tab=cloud" className={LINK_BUTTON}>
							{m.CC_FIN_Q_CLOUD_CONNECT}
						</Link>
					</div>
				)}
			</QuestionSection>

			<QuestionSection
				id="code"
				question={m.CC_FIN_Q_CODE}
				href="/costs?tab=code"
				state={code.available ? "ready" : "unavailable"}
				answer={code.modelCalls > 0 ? m.CC_FIN_Q_CODE_ANSWER(formatMoney(code.modelCalls, c)) : undefined}
				caption={m.CC_FIN_Q_CODE_CAPTION}
			>
				<div className="space-y-2 text-sm text-stone-700 dark:text-stone-300">
					{code.modelCalls <= 0 && code.compute === null ? <p className={MUTED}>{m.CC_FIN_Q_CODE_EMPTY}</p> : null}
					<p>{code.compute !== null && code.computeMonthly !== null ? m.CC_FIN_Q_CODE_COMPUTE(formatMoney(code.compute, c), formatMoney(code.computeMonthly, c)) : m.CC_FIN_Q_CODE_NO_COMPUTE}</p>
					<p>{code.savings.high > 0 ? m.CC_FIN_Q_CODE_SAVINGS(formatMoney(code.savings.low, c), formatMoney(code.savings.high, c), code.findings) : m.CC_FIN_Q_CODE_NO_SAVINGS}</p>
					<FigureList rows={code.services.map((s) => ({ key: s.key, label: s.label, href: "/costs?tab=compute", value: <Figure amount={s.amount} basis={s.basis} window={code.window} currency={c} source="compute" /> }))} />
				</div>
			</QuestionSection>

			<QuestionSection id="ai" question={m.CC_FIN_Q_AI} href="/costs" answer={m.CC_FIN_Q_AI_ANSWER(formatMoney(ai.total.amount, c))} caption={m.CC_FIN_Q_AI_CAPTION}>
				<div className="mb-3 flex h-2 w-full overflow-hidden rounded-full bg-stone-100 dark:bg-stone-800" aria-hidden="true">
					<div className="h-full bg-emerald-500" style={{ width: `${Math.round(ai.billedShare * 100)}%` }} />
					<div className="h-full bg-amber-400" style={{ width: `${100 - Math.round(ai.billedShare * 100)}%` }} />
				</div>
				<div className="mb-3 flex flex-wrap gap-3 text-xs">
					<span className="text-emerald-700 dark:text-emerald-300">{m.CC_FIN_Q_AI_BILLED(formatMoney(ai.billed, c))}</span>
					<span className="text-amber-700 dark:text-amber-300">{m.CC_FIN_Q_AI_ESTIMATED(formatMoney(ai.estimated, c))}</span>
					<span className={MUTED}>{ai.reconciles ? m.CC_FIN_Q_AI_RECONCILES : m.CC_FIN_Q_AI_NOT_RECONCILED}</span>
				</div>
				<p className={`mb-1 text-xs font-medium ${MUTED}`}>{m.CC_FIN_Q_AI_VENDORS}</p>
				<FigureList rows={ai.vendors.map((v) => ({ key: v.key, label: <span className="capitalize">{v.label}</span>, href: `/costs?${new URLSearchParams({ tab: "subscriptions", vendor: v.key }).toString()}`, value: <Figure amount={v.amount} basis={v.basis} window={period} currency={c} /> }))} />
			</QuestionSection>

			<QuestionSection
				id="projects"
				question={m.CC_FIN_Q_PROJECTS}
				href="/finance/chargeback"
				answer={projects.available ? m.CC_FIN_Q_PROJECTS_ANSWER(projects.rows.length, formatMoney(projects.total, c)) : undefined}
				caption={projects.available ? m.CC_FIN_Q_PROJECTS_CAPTION : undefined}
			>
				{projects.available ? (
					<>
						<table className="w-full text-sm">
							<thead className={`text-xs ${MUTED}`}>
								<tr>
									<th className="py-1 text-left font-medium">{m.CC_FIN_Q_PROJECTS_COLS.project}</th>
									<th className="py-1 text-right font-medium">{m.CC_FIN_Q_PROJECTS_COLS.spend}</th>
									<th className="py-1 text-right font-medium">{m.CC_FIN_Q_PROJECTS_COLS.change}</th>
								</tr>
							</thead>
							<tbody>
								{projects.rows.slice(0, 8).map((p) => (
									<tr key={p.projectId ?? p.projectName} className="border-t border-stone-100 dark:border-stone-800">
										<td className="py-1.5">
											{/* SHIELD: drill-down (F9) — a project's spend is split in chargeback. */}
											<Link href="/finance/chargeback" className="text-sky-700 hover:underline dark:text-sky-400">
												{p.projectName}
											</Link>
											{p.current ? <span className={`ml-2 text-xs ${MUTED}`}>{m.CC_FIN_Q_PROJECTS_CURRENT}</span> : null}
										</td>
										<td className="py-1.5 text-right tabular-nums">
											<Figure amount={p.total} basis={p.estimated > 0 ? (p.estimated >= p.total ? "estimated" : "mixed") : "billed"} window={period} currency={c} />
										</td>
										<td className="py-1.5 text-right">
											<TrendText trend={p.trend} />
										</td>
									</tr>
								))}
							</tbody>
						</table>
						{projects.skipped ? <p className={`mt-2 text-xs ${MUTED}`}>{m.CC_FIN_Q_PROJECTS_SKIPPED(projects.skipped)}</p> : null}
					</>
				) : (
					<p className={`text-sm ${MUTED}`}>{projects.reason === "no_permission" ? m.CC_FIN_Q_PROJECTS_NO_PERMISSION : m.CC_FIN_Q_PROJECTS_UNAVAILABLE}</p>
				)}
			</QuestionSection>
		</div>
	);
}

export function FinanceCommandCenterView({ data, refresh }: { data: Data; refresh: () => void }) {
	const m = getMessage();
	const readOnly = !data.can.manageBudgets && !data.can.manageCosts;
	return (
		<>
			<p className={`text-xs ${MUTED}`}>{m.CC_FIN_PERIOD(formatDay(data.period.start), formatDay(data.period.end))}</p>
			<PartialNote parts={data.unavailable} />
			<SetupChecklist
				steps={[
					{ id: "spend", done: data.setup.spend, label: m.CC_FIN_SETUP_SPEND, href: "/costs?tab=subscriptions" },
					{ id: "budget", done: data.setup.budget, label: m.CC_FIN_SETUP_BUDGET, href: "/costs?tab=budgets" },
					{ id: "cloud", done: data.setup.cloud, label: m.CC_FIN_SETUP_CLOUD, href: "/costs?tab=cloud" },
					{ id: "centres", done: data.setup.costCentres, label: m.CC_FIN_SETUP_CENTRES, href: "/finance/chargeback" },
					{ id: "apps", done: data.setup.apps, label: m.CC_FIN_SETUP_APPS, href: "/costs?tab=apps" },
				]}
			/>
			<StatStrip items={statsOf(data)} />
			<AttentionQueue entries={attentionOf(data, refresh)} readOnly={readOnly} />
			<Questions data={data} />
			<Drivers data={data} />
		</>
	);
}

export default function FinanceCommandCenter() {
	const m = getMessage();
	const { data, error, loading, updatedAt, refresh } = useCommandCenter<Data>("/api/finance/command-center");
	let body: React.ReactNode;
	if (data) body = <FinanceCommandCenterView data={data} refresh={refresh} />;
	else if (error) body = <ErrorFrame onRetry={refresh} />;
	else body = <LoadingFrame />;
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.NAV_GROUP_SPEND}
				title={m.CC_FIN_TITLE}
				description={m.CC_FIN_DESCRIPTION}
				icon={<Landmark className="h-4 w-4" />}
				tone={HEADER_TONE}
				actions={
					<div className="flex flex-wrap items-center gap-2">
						{data && data.can.export ? (
							<>
								<a href={exportHref(data, "pdf")} className={LINK_BUTTON}>
									{m.CC_FIN_EXPORT_PDF}
								</a>
								<a href={exportHref(data, "csv")} className={LINK_BUTTON}>
									{m.CC_FIN_EXPORT_CSV}
								</a>
							</>
						) : null}
						<RefreshButton loading={loading} updatedAt={updatedAt} onRefresh={refresh} />
					</div>
				}
			/>
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">{body}</div>
		</div>
	);
}
