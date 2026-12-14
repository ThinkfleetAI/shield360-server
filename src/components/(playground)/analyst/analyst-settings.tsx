"use client";

/**
 * Settings → AI analyst: whether it runs for the organisation, which alerts it
 * investigates on its own, where its limit comes from (the plan, or the
 * organisation's own provider key) and the optional caps an administrator may
 * add beneath it, whether people are pseudonymised in what the model is sent,
 * how the daily story pass picks its stories,
 * the model it runs on (Rex's) and what it used this month. Organisation-wide;
 * only a role that may change the analyst's settings can edit them.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import getMessage from "@/constants/messages";
import { ANALYST_CAP_KEYS, ANALYST_LIMITS, type AnalystCapKey, type AnalystLimitSource, type AnalystSettingsValues, type AnalystSettingsView } from "@/lib/platform/analyst/types";
import { alertsApi, Failed, Field, Forbidden, Loading, SELECT_CLASSES, useAlertsData } from "../alerts/parts";
import { cn } from "@/lib/utils";

const SECTION = "space-y-4 rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900";
const HEADING = "text-sm font-semibold text-stone-900 dark:text-stone-100";

const usd = (n: number) => `$${n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const tokens = (n: number) => n.toLocaleString("en-US");

/** SHIELD: a cap is unset (no limit) or a number in its range. */
const capInRange = (key: AnalystCapKey, value: number | null) =>
	value === null || (Number.isFinite(value) && value >= ANALYST_LIMITS[key].min && value <= ANALYST_LIMITS[key].max && (key === "dailyCostBudgetUsd" || Number.isInteger(value)));

/** SHIELD: where the analyst's limit comes from, and the plan's meter when it has one. */
function LimitSource({ source }: { source: AnalystLimitSource }) {
	const m = getMessage();
	if (source.kind === "none") return null;
	if (source.kind === "provider_key") {
		return (
			<div className="space-y-0.5 rounded-md border border-stone-200 bg-stone-50 p-3 text-sm dark:border-stone-800 dark:bg-stone-950">
				<p className="font-medium text-stone-900 dark:text-stone-100">{m.ANALYST_LIMIT_PROVIDER_KEY}</p>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.ANALYST_LIMIT_PROVIDER_KEY_HELP}</p>
			</div>
		);
	}
	const meter = source.meter;
	return (
		<div className="space-y-1 rounded-md border border-sky-200 bg-sky-50 p-3 text-sm dark:border-sky-900 dark:bg-sky-950/40">
			<p className="font-medium text-stone-900 dark:text-stone-100">{m.ANALYST_LIMIT_PLAN}</p>
			<p className="text-xs text-stone-600 dark:text-stone-300">{m.ANALYST_LIMIT_PLAN_HELP}</p>
			{meter === null ? (
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.ANALYST_LIMIT_PLAN_METER_UNAVAILABLE}</p>
			) : (
				<p className="text-xs font-medium text-stone-800 dark:text-stone-200">
					{meter.allowed === null || meter.remaining === null
						? m.ANALYST_LIMIT_PLAN_UNLIMITED(tokens(meter.used))
						: m.ANALYST_LIMIT_PLAN_METER(tokens(meter.used), tokens(meter.allowed), tokens(meter.remaining), new Date(meter.resetsAt).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" }))}
				</p>
			)}
			<Link href="/settings/billing" className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
				{m.ANALYST_LIMIT_PLAN_BILLING}
			</Link>
		</div>
	);
}

function Toggle({ label, help, checked, disabled, onChange }: { label: string; help: string; checked: boolean; disabled: boolean; onChange: (v: boolean) => void }) {
	return (
		<div className="flex items-start justify-between gap-4">
			<div className="space-y-0.5 text-sm">
				<p className="font-medium text-stone-800 dark:text-stone-200">{label}</p>
				<p className="text-xs text-stone-500 dark:text-stone-400">{help}</p>
			</div>
			<Switch checked={checked} disabled={disabled} onCheckedChange={onChange} aria-label={label} />
		</div>
	);
}

export default function AnalystSettings() {
	const m = getMessage();
	const [load, reload, update] = useAlertsData<AnalystSettingsView>("/api/analyst/settings");
	const [draft, setDraft] = useState<AnalystSettingsValues | null>(null);
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		if (load.state === "ready") {
			const { enabled, severityFloor, dailyTokenBudget, dailyCostBudgetUsd, hourlyRunCap, pseudonymise, autoRun, storyWindowHours, storyTopN, storyScoreFloor } = load.data;
			setDraft({ enabled, severityFloor, dailyTokenBudget, dailyCostBudgetUsd, hourlyRunCap, pseudonymise, autoRun, storyWindowHours, storyTopN, storyScoreFloor });
		}
	}, [load]);

	if (load.state === "loading" || (load.state === "ready" && !draft)) return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
	const view = load.data;
	const values = draft!;
	const readOnly = !view.canEdit;
	const set = <K extends keyof AnalystSettingsValues>(key: K, value: AnalystSettingsValues[K]) => setDraft((d) => (d ? { ...d, [key]: value } : d));
	const dirty = (Object.keys(values) as (keyof AnalystSettingsValues)[]).some((k) => values[k] !== view[k]);
	const capsValid = ANALYST_CAP_KEYS.every((key) => capInRange(key, values[key]));

	const save = async () => {
		setSaving(true);
		try {
			const saved = await alertsApi<AnalystSettingsView>("/api/analyst/settings", { method: "PUT", body: JSON.stringify(values) });
			update(() => saved);
			toast.success(m.ANALYST_SETTINGS_SAVED);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ANALYST_SAVE_FAILED);
		} finally {
			setSaving(false);
		}
	};

	// SHIELD: optional caps — empty is no limit (null); a number must be in range.
	const cap = (key: AnalystCapKey, step: number, invalid: string) => {
		const value = values[key];
		const bad = !capInRange(key, value);
		return (
			<>
				<Input
					type="number"
					min={ANALYST_LIMITS[key].min}
					max={ANALYST_LIMITS[key].max}
					step={step}
					placeholder={m.ANALYST_SETTINGS_NO_LIMIT}
					value={value === null || !Number.isFinite(value) ? "" : value}
					disabled={readOnly}
					aria-invalid={bad || undefined}
					onChange={(e) => set(key, e.target.value === "" ? null : Number(e.target.value))}
				/>
				{bad ? <span className="block text-xs text-red-600 dark:text-red-400">{invalid}</span> : null}
			</>
		);
	};

	const number = (key: "storyWindowHours" | "storyTopN" | "storyScoreFloor", step: number) => (
		<Input
			type="number"
			min={ANALYST_LIMITS[key].min}
			max={ANALYST_LIMITS[key].max}
			step={step}
			value={Number.isFinite(values[key]) ? values[key] : ""}
			disabled={readOnly}
			onChange={(e) => set(key, e.target.value === "" ? Number.NaN : Number(e.target.value))}
		/>
	);

	return (
		<div className="flex max-w-3xl flex-col gap-4">
			{readOnly ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.ANALYST_SETTINGS_READ_ONLY}</p> : null}

			<section className={SECTION} aria-labelledby="analyst-model">
				<h2 id="analyst-model" className={HEADING}>
					{m.ANALYST_SETTINGS_MODEL}
				</h2>
				{view.model.configured ? (
					<p className="text-sm text-stone-700 dark:text-stone-300">
						{m.ANALYST_SETTINGS_MODEL_IN_USE(view.model.provider || "", view.model.model || "")}
						{view.model.managed ? ` ${m.ANALYST_SETTINGS_MODEL_MANAGED}` : null}
					</p>
				) : (
					<p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
						{m.ANALYST_NO_MODEL_NOTE}
					</p>
				)}
				<Link href="/chat/settings" className="text-sm font-medium text-sky-700 hover:underline dark:text-sky-400">
					{view.model.configured ? m.ANALYST_CHANGE_MODEL : m.ANALYST_CONFIGURE_MODEL}
				</Link>
			</section>

			<section className={SECTION} aria-labelledby="analyst-behaviour">
				<h2 id="analyst-behaviour" className={HEADING}>
					{m.ANALYST_SETTINGS_BEHAVIOUR}
				</h2>
				<Toggle label={m.ANALYST_SETTINGS_ENABLED} help={m.ANALYST_SETTINGS_ENABLED_HELP} checked={values.enabled} disabled={readOnly} onChange={(v) => set("enabled", v)} />
				{/* SHIELD: AI analyst on demand — off by default; the floor applies only when it is on. */}
				<Toggle label={m.ANALYST_SETTINGS_AUTO_RUN} help={m.ANALYST_SETTINGS_AUTO_RUN_HELP} checked={values.autoRun} disabled={readOnly} onChange={(v) => set("autoRun", v)} />
				<Field label={m.ANALYST_SETTINGS_FLOOR} help={m.ANALYST_SETTINGS_FLOOR_HELP}>
					<select className={cn(SELECT_CLASSES, "max-w-xs")} value={values.severityFloor} disabled={readOnly || !values.autoRun} onChange={(e) => set("severityFloor", e.target.value as AnalystSettingsValues["severityFloor"])}>
						<option value="info">{m.ALERT_SEVERITY_INFO}</option>
						<option value="warning">{m.ALERT_SEVERITY_WARNING}</option>
						<option value="critical">{m.ALERT_SEVERITY_CRITICAL}</option>
					</select>
				</Field>
				<Toggle label={m.ANALYST_SETTINGS_PSEUDONYMISE} help={m.ANALYST_SETTINGS_PSEUDONYMISE_HELP} checked={values.pseudonymise} disabled={readOnly} onChange={(v) => set("pseudonymise", v)} />
			</section>

			<section className={SECTION} aria-labelledby="analyst-budget">
				<div className="space-y-1">
					<h2 id="analyst-budget" className={HEADING}>
						{m.ANALYST_SETTINGS_BUDGET}
					</h2>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.ANALYST_SETTINGS_BUDGET_HELP}</p>
				</div>
				<LimitSource source={view.limitSource} />
				<div className="grid gap-4 sm:grid-cols-3">
					<Field label={m.ANALYST_SETTINGS_TOKENS} help={m.ANALYST_SETTINGS_TOKENS_HELP}>
						{cap("dailyTokenBudget", 1000, m.ANALYST_SETTINGS_INVALID_TOKENS)}
					</Field>
					<Field label={m.ANALYST_SETTINGS_COST} help={m.ANALYST_SETTINGS_COST_HELP}>
						{cap("dailyCostBudgetUsd", 0.5, m.ANALYST_SETTINGS_INVALID_COST)}
					</Field>
					<Field label={m.ANALYST_SETTINGS_CAP} help={m.ANALYST_SETTINGS_CAP_HELP}>
						{cap("hourlyRunCap", 1, m.ANALYST_SETTINGS_INVALID_CAP)}
					</Field>
				</div>
			</section>

			<section className={SECTION} aria-labelledby="analyst-stories">
				<div className="space-y-1">
					<h2 id="analyst-stories" className={HEADING}>
						{m.ANALYST_SETTINGS_STORIES}
					</h2>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.ANALYST_SETTINGS_STORIES_HELP}</p>
				</div>
				<div className="grid gap-4 sm:grid-cols-3">
					<Field label={m.ANALYST_SETTINGS_STORY_WINDOW} help={m.ANALYST_SETTINGS_STORY_WINDOW_HELP}>
						{number("storyWindowHours", 1)}
					</Field>
					<Field label={m.ANALYST_SETTINGS_STORY_TOP_N} help={m.ANALYST_SETTINGS_STORY_TOP_N_HELP}>
						{number("storyTopN", 1)}
					</Field>
					<Field label={m.ANALYST_SETTINGS_STORY_FLOOR} help={m.ANALYST_SETTINGS_STORY_FLOOR_HELP}>
						{number("storyScoreFloor", 0.5)}
					</Field>
				</div>
			</section>

			{!readOnly ? (
				<div className="flex justify-end">
					<Button onClick={save} disabled={!dirty || !capsValid || saving}>
						{saving ? m.ANALYST_SAVING : m.ANALYST_SAVE}
					</Button>
				</div>
			) : null}

			<section className={SECTION} aria-labelledby="analyst-usage">
				<h2 id="analyst-usage" className={HEADING}>
					{m.ANALYST_SETTINGS_USAGE}
				</h2>
				<dl className="grid gap-3 text-sm sm:grid-cols-3">
					{[
						[m.ANALYST_USAGE_RUNS, String(view.usage.month.runs)],
						[m.ANALYST_USAGE_TOKENS, view.usage.month.tokens.toLocaleString("en-GB")],
						[m.ANALYST_USAGE_COST, usd(view.usage.month.costUsd)],
						[m.ANALYST_USAGE_FINDINGS, String(view.usage.month.findings)],
						[m.ANALYST_USAGE_FEEDBACK, m.ANALYST_USAGE_FEEDBACK_VALUE(view.usage.month.useful, view.usage.month.noise)],
						[m.ANALYST_USAGE_TODAY, m.ANALYST_USAGE_TODAY_VALUE(view.usage.today.tokens.toLocaleString("en-GB"), usd(view.usage.today.costUsd))],
					].map(([label, value]) => (
						<div key={label}>
							<dt className="text-xs text-stone-500 dark:text-stone-400">{label}</dt>
							<dd className="font-medium text-stone-900 dark:text-stone-100">{value}</dd>
						</div>
					))}
				</dl>
			</section>
		</div>
	);
}
