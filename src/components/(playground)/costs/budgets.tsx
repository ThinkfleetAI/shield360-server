"use client";

import Link from "next/link";

/**
 * Costs → Budgets.
 *
 * Each budget with what it has spent this period, where it is forecast to
 * end, and its status; the whole project's month and forecast above them, with
 * the method in words. Managers add, change and remove budgets, recalculate
 * them now, and set the zone budget periods follow. Every list has its
 * loading, empty, forbidden and failed state; a budget not yet measured says so
 * rather than showing $0.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Empty, Failed, Field, Forbidden, Loading, SELECT_CLASSES, useScopeKey } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import {
	BUDGET_BASES,
	BUDGET_PERIODS,
	BUDGET_SCOPE_TYPES,
	DEFAULT_THRESHOLDS,
	budgetBars,
	type BudgetBasis,
	type BudgetList,
	type BudgetOptions,
	type BudgetPeriod,
	type BudgetScopeType,
	type BudgetStatus,
	type BudgetView,
	type Forecast,
	type ProjectForecast,
} from "@/lib/budgets/shared";
import { allTimeZones } from "@/lib/timezone";
import { getRequestHeaders } from "@/utils/api";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
// SHIELD: budget enforcement.
import {
	EnforcementEditor,
	OverridesPanel,
	enforcementBody,
	enforcementDraft,
	enforcementSummary,
	type EnforcementDraft,
} from "@/components/(playground)/costs/budget-enforcement";
// SHIELD: vendor spend limits — caps set in vendors' consoles, mirrored.
import VendorLimitsPanel from "@/components/(playground)/costs/vendor-limits";
import { cn } from "@/lib/utils";

// ------------------------------------------------------------------ data

class BudgetsApiError extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

export async function budgetsApi<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, {
		...init,
		cache: "no-store",
		headers: getRequestHeaders(init?.body ? { "Content-Type": "application/json" } : undefined),
	});
	const body = (await response.json().catch(() => ({}))) as { data?: T; err?: string };
	if (!response.ok) throw new BudgetsApiError(body.err || getMessage().BUDGETS_LOAD_FAILED, response.status);
	return body.data as T;
}

type Load<T> =
	| { state: "loading" }
	| { state: "forbidden"; message: string }
	| { state: "error"; message: string }
	| { state: "ready"; data: T };

/** Loads `url` for the current project and environment; a later answer for an older one is dropped. */
export function useBudgetsData<T>(url: string | null): [Load<T>, () => void, (update: (current: T) => T) => void] {
	const scopeKey = useScopeKey();
	const [load, setLoad] = useState<Load<T>>({ state: "loading" });
	const latest = useRef(0);

	const fetchNow = useCallback(() => {
		if (!url || scopeKey === null) return;
		const id = ++latest.current;
		setLoad({ state: "loading" });
		budgetsApi<T>(url)
			.then((data) => id === latest.current && setLoad({ state: "ready", data }))
			.catch((err: unknown) => {
				if (id !== latest.current) return;
				const message = err instanceof Error ? err.message : getMessage().BUDGETS_LOAD_FAILED;
				setLoad(err instanceof BudgetsApiError && err.status === 403 ? { state: "forbidden", message } : { state: "error", message });
			});
	}, [url, scopeKey]);

	useEffect(() => {
		fetchNow();
	}, [fetchNow]);

	const update = useCallback((fn: (current: T) => T) => {
		setLoad((current) => (current.state === "ready" ? { state: "ready", data: fn(current.data) } : current));
	}, []);

	return [load, fetchNow, update];
}

// --------------------------------------------------------------- display

export function usd(value: number): string {
	return new Intl.NumberFormat("en-US", {
		style: "currency",
		currency: "USD",
		maximumFractionDigits: Math.abs(value) >= 1000 ? 0 : 2,
	}).format(Number.isFinite(value) ? value : 0);
}

function scopeTypeLabel(type: BudgetScopeType): string {
	const m = getMessage();
	return {
		project: m.BUDGETS_SCOPE_PROJECT,
		team: m.BUDGETS_SCOPE_TEAM,
		person: m.BUDGETS_SCOPE_PERSON,
		tool: m.BUDGETS_SCOPE_TOOL,
		model: m.BUDGETS_SCOPE_MODEL,
		api_key: m.BUDGETS_SCOPE_API_KEY,
		app: m.BUDGETS_SCOPE_APP,
	}[type];
}

function periodLabel(period: BudgetPeriod): string {
	const m = getMessage();
	return period === "quarterly" ? m.BUDGETS_PERIOD_QUARTERLY : m.BUDGETS_PERIOD_MONTHLY;
}

function basisLabel(basis: BudgetBasis): string {
	const m = getMessage();
	return basis === "total" ? m.BUDGETS_BASIS_TOTAL : m.BUDGETS_BASIS_CHARGED;
}

const STATUS_TONE: Record<BudgetStatus, string> = {
	over: "bg-red-50 text-red-800 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
	at_risk: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
	on_track: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	no_data: "bg-stone-50 text-stone-600 ring-stone-200 dark:bg-stone-900 dark:text-stone-300 dark:ring-stone-700",
};

function StatusBadge({ status, enabled }: { status: BudgetStatus; enabled: boolean }) {
	const m = getMessage();
	const label = !enabled
		? m.BUDGETS_PAUSED
		: { over: m.BUDGETS_STATUS_OVER, at_risk: m.BUDGETS_STATUS_AT_RISK, on_track: m.BUDGETS_STATUS_ON_TRACK, no_data: m.BUDGETS_STATUS_NO_DATA }[status];
	return (
		<span className={`inline-flex shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${STATUS_TONE[enabled ? status : "no_data"]}`}>
			{label}
		</span>
	);
}

/** How the forecast was made, in sentences. */
export function methodSentences(forecast: Forecast): string[] {
	const m = getMessage();
	const method = forecast.method;
	const out: string[] = [];
	switch (method.kind) {
		case "trend":
			out.push(m.BUDGETS_METHOD_TREND(usd(method.trendPerDay ?? 0)));
			break;
		case "short_history":
			out.push(m.BUDGETS_METHOD_SHORT);
			break;
		case "flat_average":
			out.push(m.BUDGETS_METHOD_FLAT);
			break;
		case "no_usage":
			out.push(m.BUDGETS_METHOD_NO_USAGE);
			break;
		default:
			out.push(m.BUDGETS_METHOD_RUN_RATE(usd(method.dailyRate), method.historyDays));
	}
	if (method.weekendFactor !== null) out.push(m.BUDGETS_METHOD_WEEKEND(Math.round(method.weekendFactor * 100)));
	if (method.history === "share_of_project") out.push(m.BUDGETS_METHOD_SHARE);
	if (method.seatsRemaining > 0) out.push(m.BUDGETS_METHOD_SEATS(usd(method.seatsRemaining)));
	if (method.kind === "run_rate" || method.kind === "trend") out.push(m.BUDGETS_METHOD_RANGE);
	return out;
}

/** Spent as a solid bar, the forecast as a lighter one behind it, the budget as a line. */
function ProgressBar({ spent, forecast, amount, thresholds }: { spent: number; forecast: number | null; amount: number; thresholds: number[] }) {
	const m = getMessage();
	const bars = budgetBars(spent, forecast, amount);
	const budgetAt = Math.min(100, (amount / bars.scaleMax) * 100);
	const over = spent >= amount;
	const forecastOver = forecast !== null && forecast >= amount;
	return (
		<div className="space-y-1">
			<div
				className="relative h-2.5 w-full overflow-hidden rounded-full bg-stone-100 dark:bg-stone-800"
				role="img"
				aria-label={`${m.BUDGETS_LEGEND_SPENT} ${usd(spent)}, ${m.BUDGETS_LEGEND_FORECAST} ${forecast === null ? "—" : usd(forecast)}, ${m.BUDGETS_LEGEND_BUDGET} ${usd(amount)}`}
			>
				{bars.forecast !== null ? (
					<div
						className={`absolute inset-y-0 left-0 rounded-full ${forecastOver ? "bg-amber-300/70 dark:bg-amber-700/60" : "bg-emerald-200 dark:bg-emerald-900/70"}`}
						style={{ width: `${bars.forecast}%` }}
					/>
				) : null}
				<div
					className={`absolute inset-y-0 left-0 rounded-full ${over ? "bg-red-500" : forecastOver ? "bg-amber-500" : "bg-emerald-600"}`}
					style={{ width: `${bars.spent}%` }}
				/>
				{thresholds
					.filter((t) => t < 100)
					.map((t) => (
						<div
							key={t}
							className="absolute inset-y-0 w-px bg-stone-400/70 dark:bg-stone-500/70"
							style={{ left: `${Math.min(100, ((amount * t) / 100 / bars.scaleMax) * 100)}%` }}
							aria-hidden
						/>
					))}
				<div className="absolute inset-y-0 w-0.5 bg-stone-900 dark:bg-stone-100" style={{ left: `calc(${budgetAt}% - 1px)` }} aria-hidden />
			</div>
			<div className="flex flex-wrap gap-x-3 text-[11px] text-stone-500 dark:text-stone-400" aria-hidden>
				<span className="flex items-center gap-1">
					<span className={`h-2 w-2 rounded-full ${over ? "bg-red-500" : forecastOver ? "bg-amber-500" : "bg-emerald-600"}`} />
					{m.BUDGETS_LEGEND_SPENT}
				</span>
				<span className="flex items-center gap-1">
					<span className={`h-2 w-2 rounded-full ${forecastOver ? "bg-amber-300" : "bg-emerald-200 dark:bg-emerald-900"}`} />
					{m.BUDGETS_LEGEND_FORECAST}
				</span>
				<span className="flex items-center gap-1">
					<span className="h-2 w-0.5 bg-stone-900 dark:bg-stone-100" />
					{m.BUDGETS_LEGEND_BUDGET}
				</span>
			</div>
		</div>
	);
}

// ------------------------------------------------------ project forecast

function ProjectForecastPanel() {
	const m = getMessage();
	const [load, reload] = useBudgetsData<ProjectForecast>("/api/budgets/forecast");
	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return null;
	if (load.state === "error") return <Failed message={m.BUDGETS_FORECAST_FAILED} onRetry={reload} />;
	const data = load.data;
	const figure = (basis: BudgetBasis) => {
		const forecast = data.forecast[basis];
		return (
			<div key={basis} className="min-w-0 space-y-1">
				<p className="text-xs font-medium text-stone-500 dark:text-stone-400" title={basis === "total" ? m.BUDGETS_BASIS_TOTAL_HINT : m.BUDGETS_BASIS_CHARGED_HINT}>
					{basisLabel(basis)}
				</p>
				<p className="text-sm text-stone-600 dark:text-stone-300">
					{m.BUDGETS_SPENT_SO_FAR}: <span className="font-medium text-stone-900 dark:text-stone-100">{usd(data.spent[basis])}</span>
				</p>
				<p className="text-sm text-stone-600 dark:text-stone-300">
					{m.BUDGETS_FORECAST_AT_END}: <span className="text-lg font-semibold text-stone-900 dark:text-stone-100">{usd(forecast.point)}</span>{" "}
					<span className="text-xs text-stone-500 dark:text-stone-400">{m.BUDGETS_RANGE(usd(forecast.low), usd(forecast.high))}</span>
				</p>
			</div>
		);
	};
	return (
		<section className="rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900">
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.BUDGETS_PROJECT_FORECAST_TITLE}</h3>
				<span className="text-xs text-stone-500 dark:text-stone-400">{data.periodKey}</span>
			</div>
			<div className="mt-3 grid gap-4 sm:grid-cols-2">{BUDGET_BASES.map(figure)}</div>
			<details className="mt-3 text-xs text-stone-600 dark:text-stone-400">
				<summary className="cursor-pointer font-medium text-stone-700 dark:text-stone-300">{m.BUDGETS_METHOD_TITLE}</summary>
				<ul className="mt-1 list-disc space-y-0.5 pl-5">
					{methodSentences(data.forecast.total).map((line) => (
						<li key={line}>{line}</li>
					))}
				</ul>
			</details>
		</section>
	);
}

// ------------------------------------------------------------------ form

type Form = {
	name: string;
	scopeType: BudgetScopeType;
	scopeValue: string;
	period: BudgetPeriod;
	amount: string;
	basis: BudgetBasis;
	thresholds: string;
	ownerUserId: string;
	enabled: boolean;
	enforcement: EnforcementDraft;
};

const formOf = (b: BudgetView | null): Form => ({
	name: b?.name ?? "",
	scopeType: b?.scopeType ?? "project",
	scopeValue: b?.scopeValue ?? "",
	period: b?.period ?? "monthly",
	amount: b ? String(b.amountUsd) : "",
	basis: b?.basis ?? "charged",
	thresholds: (b?.thresholds ?? DEFAULT_THRESHOLDS).join(", "),
	ownerUserId: b?.ownerUserId ?? "",
	enabled: b?.enabled ?? true,
	enforcement: enforcementDraft(b?.enforcement),
});

function choicesFor(type: BudgetScopeType, options: BudgetOptions | null): { value: string; label: string }[] {
	if (!options) return [];
	const plain = (list: string[]) => list.map((v) => ({ value: v, label: v }));
	switch (type) {
		case "team":
			return plain(options.teams);
		case "person":
			return plain(options.people);
		case "tool":
			return plain(options.tools);
		case "model":
			return plain(options.models);
		case "api_key":
			return options.apiKeys.map((k) => ({ value: k.id, label: k.label }));
		// SHIELD: cost per app — the apps with priced usage lately.
		case "app":
			return plain(options.apps ?? []);
		default:
			return [];
	}
}

function BudgetDialog({ budget, onClose, onSaved }: { budget: BudgetView | null; onClose: () => void; onSaved: (b: BudgetView) => void }) {
	const m = getMessage();
	const [form, setForm] = useState<Form>(() => formOf(budget));
	const [saving, setSaving] = useState(false);
	const [options] = useBudgetsData<BudgetOptions>("/api/budgets/options");
	const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
	const ready = options.state === "ready" ? options.data : null;
	const teamsAvailable = !!ready && ready.teams.length > 0;

	// Keep the stored value selectable even when it has not spent lately.
	const choices = useMemo(() => {
		const list = choicesFor(form.scopeType, ready);
		if (form.scopeValue && !list.some((c) => c.value === form.scopeValue)) {
			const label = budget && budget.scopeValue === form.scopeValue ? budget.scopeLabel || form.scopeValue : form.scopeValue;
			list.unshift({ value: form.scopeValue, label });
		}
		return list;
	}, [form.scopeType, form.scopeValue, ready, budget]);

	const thresholds = form.thresholds
		.split(/[,\s]+/)
		.filter(Boolean)
		.map((t) => Number(t));
	const amount = Number(form.amount);
	const valid =
		form.name.trim() !== "" &&
		Number.isFinite(amount) &&
		amount > 0 &&
		thresholds.length > 0 &&
		thresholds.every((t) => Number.isInteger(t) && t >= 1 && t <= 1000) &&
		(form.scopeType === "project" || form.scopeValue !== "") &&
		enforcementBody(form.enforcement) !== null;

	const save = async () => {
		setSaving(true);
		try {
			const label = choices.find((c) => c.value === form.scopeValue)?.label;
			const saved = await budgetsApi<BudgetView>(budget ? `/api/budgets/${budget.id}` : "/api/budgets", {
				method: budget ? "PATCH" : "POST",
				body: JSON.stringify({
					name: form.name.trim(),
					scopeType: form.scopeType,
					scopeValue: form.scopeType === "project" ? null : form.scopeValue,
					scopeLabel: form.scopeType === "api_key" && label && label !== form.scopeValue ? label : null,
					period: form.period,
					amountUsd: amount,
					basis: form.basis,
					thresholds,
					ownerUserId: form.ownerUserId || null,
					enabled: form.enabled,
					enforcement: enforcementBody(form.enforcement),
				}),
			});
			toast.success(m.BUDGETS_SAVED);
			onSaved(saved);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.BUDGETS_SAVE_FAILED);
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog open onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="max-h-[90vh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{budget ? m.BUDGETS_FORM_EDIT_TITLE : m.BUDGETS_FORM_NEW_TITLE}</DialogTitle>
					<DialogDescription>{m.BUDGETS_FORM_DESCRIPTION}</DialogDescription>
				</DialogHeader>
				<div className="space-y-3">
					<Field label={m.BUDGETS_FORM_NAME}>
						<Input value={form.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} />
					</Field>
					<Field label={m.BUDGETS_FORM_SCOPE}>
						<select
							className={SELECT_CLASSES}
							value={form.scopeType}
							onChange={(e) => set({ scopeType: e.target.value as BudgetScopeType, scopeValue: "" })}
						>
							{BUDGET_SCOPE_TYPES.map((type) => (
								<option key={type} value={type} disabled={type === "team" && !teamsAvailable && form.scopeType !== "team"}>
									{scopeTypeLabel(type)}
									{type === "team" && ready && !teamsAvailable ? ` — ${m.BUDGETS_FORM_TEAM_UNAVAILABLE}` : ""}
								</option>
							))}
						</select>
					</Field>
					{form.scopeType === "app" ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.BUDGETS_FORM_APP_HINT}</p> : null}
					{form.scopeType === "team" && ready && !teamsAvailable ? (
						<p className="text-xs text-amber-700 dark:text-amber-400">{m.BUDGET_TEAM_UNAVAILABLE}</p>
					) : null}
					{form.scopeType !== "project" ? (
						<Field label={m.BUDGETS_FORM_SCOPE_VALUE}>
							{options.state === "loading" ? (
								<p className="text-xs text-stone-500 dark:text-stone-400">{m.BUDGETS_FORM_OPTIONS_LOADING}</p>
							) : options.state !== "ready" ? (
								<p className="text-xs text-red-600 dark:text-red-400">{m.BUDGETS_FORM_OPTIONS_FAILED}</p>
							) : choices.length ? (
								<select className={SELECT_CLASSES} value={form.scopeValue} onChange={(e) => set({ scopeValue: e.target.value })}>
									<option value="">{m.BUDGETS_FORM_SCOPE_PICK}</option>
									{choices.map((c) => (
										<option key={c.value} value={c.value}>
											{c.label}
										</option>
									))}
								</select>
							) : (
								<p className="text-xs text-stone-500 dark:text-stone-400">{m.BUDGETS_FORM_NO_OPTIONS}</p>
							)}
						</Field>
					) : null}
					<div className="grid grid-cols-2 gap-3">
						<Field label={m.BUDGETS_FORM_PERIOD}>
							<select className={SELECT_CLASSES} value={form.period} onChange={(e) => set({ period: e.target.value as BudgetPeriod })}>
								{BUDGET_PERIODS.map((p) => (
									<option key={p} value={p}>
										{periodLabel(p)}
									</option>
								))}
							</select>
						</Field>
						<Field label={m.BUDGETS_FORM_AMOUNT}>
							<Input type="number" min={0.01} step="0.01" inputMode="decimal" value={form.amount} onChange={(e) => set({ amount: e.target.value })} />
						</Field>
					</div>
					<fieldset className="space-y-2 text-sm">
						<legend className="font-medium text-stone-800 dark:text-stone-200">{m.BUDGETS_FORM_BASIS}</legend>
						{BUDGET_BASES.map((basis) => (
							<label key={basis} className="flex items-start gap-2">
								<input type="radio" name="basis" className="mt-1" checked={form.basis === basis} onChange={() => set({ basis })} />
								<span>
									<span className="font-medium text-stone-800 dark:text-stone-200">{basisLabel(basis)}</span>
									<span className="block text-xs text-stone-500 dark:text-stone-400">
										{basis === "total" ? m.BUDGETS_BASIS_TOTAL_HINT : m.BUDGETS_BASIS_CHARGED_HINT}
									</span>
								</span>
							</label>
						))}
					</fieldset>
					<Field label={m.BUDGETS_FORM_THRESHOLDS} help={m.BUDGETS_FORM_THRESHOLDS_HINT}>
						<Input value={form.thresholds} onChange={(e) => set({ thresholds: e.target.value })} />
					</Field>
					<Field label={m.BUDGETS_FORM_OWNER}>
						<select
							className={SELECT_CLASSES}
							value={form.ownerUserId}
							disabled={!ready}
							onChange={(e) => set({ ownerUserId: e.target.value })}
						>
							<option value="">{m.BUDGETS_NO_OWNER}</option>
							{(ready?.owners ?? []).map((o) => (
								<option key={o.id} value={o.id}>
									{o.name ? `${o.name} (${o.email})` : o.email}
								</option>
							))}
							{form.ownerUserId && ready && !ready.owners.some((o) => o.id === form.ownerUserId) ? (
								<option value={form.ownerUserId}>{budget?.ownerEmail || form.ownerUserId}</option>
							) : null}
						</select>
					</Field>
					<EnforcementEditor value={form.enforcement} onChange={(enforcement) => set({ enforcement })} />
					<label className="flex items-center gap-2 text-sm font-medium text-stone-800 dark:text-stone-200">
						<Switch checked={form.enabled} onCheckedChange={(enabled) => set({ enabled })} aria-label={m.BUDGETS_FORM_ENABLED} />
						{m.BUDGETS_FORM_ENABLED}
					</label>
				</div>
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>
						{m.BUDGETS_CANCEL}
					</Button>
					<Button onClick={save} disabled={saving || !valid}>
						{saving ? m.BUDGETS_FORM_SAVING : m.BUDGETS_FORM_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

// ------------------------------------------------------------------- row

/** SHIELD: drill-down — where a budget's spending is listed: the person's report, the app or key tab, else the spend report. */
export function budgetSpendHref(b: Pick<BudgetView, "scopeType" | "scopeValue">): string {
	if (b.scopeType === "person" && b.scopeValue) return `/costs?${new URLSearchParams({ user: b.scopeValue }).toString()}`;
	if (b.scopeType === "app") return "/costs?tab=apps";
	if (b.scopeType === "api_key") return "/costs?tab=keys";
	return "/costs";
}

function BudgetRow({ budget, canManage, onEdit, onDelete }: { budget: BudgetView; canManage: boolean; onEdit: () => void; onDelete: () => void }) {
	const m = getMessage();
	const snap = budget.snapshot;
	const scope =
		budget.scopeType === "project"
			? scopeTypeLabel("project")
			: `${scopeTypeLabel(budget.scopeType)}: ${budget.scopeLabel || budget.scopeValue || ""}`;
	return (
		<li id={`budget-${budget.id}`} className="space-y-2 p-4">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="min-w-0 space-y-0.5">
					<div className="flex flex-wrap items-center gap-2">
						<span className="truncate text-sm font-medium text-stone-900 dark:text-stone-100">{budget.name}</span>
						<StatusBadge status={budget.status} enabled={budget.enabled} />
					</div>
					<p className="text-xs text-stone-500 dark:text-stone-400">
						{[
							scope,
							`${periodLabel(budget.period)}${snap ? ` · ${snap.periodKey}` : ""}`,
							basisLabel(budget.basis),
							budget.ownerEmail ? m.BUDGETS_OWNER(budget.ownerEmail) : m.BUDGETS_NO_OWNER,
						].join(" · ")}
					</p>
				</div>
				{canManage ? (
					<div className="flex shrink-0 items-center gap-1">
						<DemoReadOnly>
							<Button size="sm" variant="ghost" onClick={onEdit} aria-label={`${m.BUDGETS_EDIT} ${budget.name}`}>
								<Pencil className="h-3.5 w-3.5" aria-hidden />
							</Button>
						</DemoReadOnly>
						<DemoReadOnly>
							<Button size="sm" variant="ghost" onClick={onDelete} aria-label={`${m.BUDGETS_DELETE} ${budget.name}`}>
								<Trash2 className="h-3.5 w-3.5" aria-hidden />
							</Button>
						</DemoReadOnly>
					</div>
				) : null}
			</div>
			{snap ? (
				<>
					<ProgressBar spent={snap.spent} forecast={snap.forecast.point} amount={budget.amountUsd} thresholds={budget.thresholds} />
					<div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-xs text-stone-600 dark:text-stone-300">
						<span className="font-medium text-stone-900 dark:text-stone-100">
							{m.BUDGETS_SPENT_OF(usd(snap.spent), usd(budget.amountUsd), Math.round(budget.amountUsd > 0 ? (snap.spent / budget.amountUsd) * 100 : 0))}
						</span>
						<span title={methodSentences(snap.forecast).join(" ")}>
							{m.BUDGETS_FORECAST_LINE(usd(snap.forecast.point), usd(snap.forecast.low), usd(snap.forecast.high))}
						</span>
					</div>
					<p className="text-[11px] text-stone-500 dark:text-stone-400">
						{[
							m.BUDGETS_THRESHOLDS(budget.thresholds.map((t) => `${t}%`).join(", ")),
							budget.lastEvaluatedAt ? m.BUDGETS_MEASURED_AT(new Date(budget.lastEvaluatedAt).toLocaleString()) : "",
						]
							.filter(Boolean)
							.join(" · ")}
					</p>
					{snap.approximate ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.BUDGETS_APPROXIMATE}</p> : null}
					{enforcementSummary(budget.enforcement) ? <p className="text-[11px] text-stone-600 dark:text-stone-300">{enforcementSummary(budget.enforcement)}</p> : null}
				</>
			) : (
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.BUDGETS_NOT_MEASURED}</p>
			)}
			{budget.lastError ? <p className="text-xs text-red-600 dark:text-red-400">{budget.lastError}</p> : null}
			{/* SHIELD: drill-down — the spending this budget measures, down to its lines. */}
			<Link href={budgetSpendHref(budget)} className="inline-block text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
				{m.BUDGETS_OPEN_SPEND}
			</Link>
		</li>
	);
}

// ------------------------------------------------------------------ page

export default function Budgets() {
	const m = getMessage();
	const [list, reload, update] = useBudgetsData<BudgetList>("/api/budgets");
	const [dialog, setDialog] = useState<{ budget: BudgetView | null } | null>(null);
	const [deleting, setDeleting] = useState<BudgetView | null>(null);
	const [busy, setBusy] = useState(false);
	const zones = useMemo(() => allTimeZones(), []);

	const saved = (budget: BudgetView) => {
		update((current) => ({
			...current,
			budgets: current.budgets.some((b) => b.id === budget.id)
				? current.budgets.map((b) => (b.id === budget.id ? budget : b))
				: [...current.budgets, budget],
		}));
		setDialog(null);
		// The new or changed budget is measured in the background; pick that up shortly.
		window.setTimeout(reload, 8000);
	};

	const remove = async () => {
		if (!deleting) return;
		setBusy(true);
		try {
			await budgetsApi(`/api/budgets/${deleting.id}`, { method: "DELETE" });
			update((current) => ({ ...current, budgets: current.budgets.filter((b) => b.id !== deleting.id) }));
			toast.success(m.BUDGETS_DELETED);
			setDeleting(null);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.BUDGETS_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};

	const recalculate = async () => {
		setBusy(true);
		try {
			const result = await budgetsApi<{ evaluated: number }>("/api/budgets/evaluate", { method: "POST" });
			toast.success(m.BUDGETS_RECALCULATED(result.evaluated));
			reload();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.BUDGETS_LOAD_FAILED);
		} finally {
			setBusy(false);
		}
	};

	const changeZone = async (timeZone: string) => {
		setBusy(true);
		try {
			await budgetsApi("/api/budgets/settings", { method: "PATCH", body: JSON.stringify({ timeZone }) });
			update((current) => ({ ...current, timeZone }));
			toast.success(m.BUDGETS_ZONE_SAVED);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.BUDGETS_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};

	if (list.state === "loading") return <Loading />;
	if (list.state === "forbidden") return <Forbidden message={list.message || m.BUDGETS_FORBIDDEN} />;
	if (list.state === "error") return <Failed message={list.message} onRetry={reload} />;

	const { canManage, budgets, timeZone } = list.data;
	const addButton = canManage ? (
		<DemoReadOnly>
			<Button size="sm" onClick={() => setDialog({ budget: null })}>
				<Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
				{m.BUDGETS_NEW}
			</Button>
		</DemoReadOnly>
	) : null;

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="max-w-2xl space-y-1">
					<h2 className="text-base font-semibold text-stone-900 dark:text-stone-100">{m.BUDGETS_TITLE}</h2>
					<p className="text-sm text-stone-600 dark:text-stone-400">{m.BUDGETS_SUBTITLE}</p>
					{canManage ? (
						<label className="flex flex-wrap items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
							<span>{m.BUDGETS_ZONE_LABEL}</span>
							<select
								className={cn(SELECT_CLASSES, "h-7 w-auto text-xs")}
								value={timeZone}
								disabled={busy}
								onChange={(e) => changeZone(e.target.value)}
							>
								{(zones.includes(timeZone) ? zones : [timeZone, ...zones]).map((z) => (
									<option key={z} value={z}>
										{z}
									</option>
								))}
							</select>
						</label>
					) : (
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.BUDGETS_ZONE(timeZone)}</p>
					)}
				</div>
				<div className="flex items-center gap-2">
					{canManage && budgets.length ? (
						<DemoReadOnly>
							<Button size="sm" variant="outline" onClick={recalculate} disabled={busy}>
								<RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} aria-hidden />
								{busy ? m.BUDGETS_RECALCULATING : m.BUDGETS_RECALCULATE}
							</Button>
						</DemoReadOnly>
					) : null}
					{budgets.length ? addButton : null}
				</div>
			</div>

			<ProjectForecastPanel />

			<div className="grid gap-3 text-xs text-stone-600 sm:grid-cols-2 dark:text-stone-400">
				<p>
					<span className="font-medium text-stone-800 dark:text-stone-200">{m.BUDGETS_BASIS_CHARGED}.</span> {m.BUDGETS_BASIS_CHARGED_HINT}
				</p>
				<p>
					<span className="font-medium text-stone-800 dark:text-stone-200">{m.BUDGETS_BASIS_TOTAL}.</span> {m.BUDGETS_BASIS_TOTAL_HINT}
				</p>
			</div>

			{!canManage ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.BUDGETS_READ_ONLY}</p> : null}

			{!budgets.length ? (
				<Empty action={addButton}>{canManage ? m.BUDGETS_EMPTY : m.BUDGETS_EMPTY_READ_ONLY}</Empty>
			) : (
				<ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
					{budgets.map((budget) => (
						<BudgetRow
							key={budget.id}
							budget={budget}
							canManage={canManage}
							onEdit={() => setDialog({ budget })}
							onDelete={() => setDeleting(budget)}
						/>
					))}
				</ul>
			)}

			<VendorLimitsPanel />

			<OverridesPanel />

			{dialog ? <BudgetDialog budget={dialog.budget} onClose={() => setDialog(null)} onSaved={saved} /> : null}

			<AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{m.BUDGETS_DELETE}</AlertDialogTitle>
						<AlertDialogDescription>{deleting ? m.BUDGETS_DELETE_CONFIRM(deleting.name) : ""}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={busy}>{m.BUDGETS_CANCEL}</AlertDialogCancel>
						<AlertDialogAction onClick={remove} disabled={busy}>
							{m.BUDGETS_DELETE}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}
