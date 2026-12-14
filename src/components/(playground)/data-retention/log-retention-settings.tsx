"use client";

/**
 * SHIELD: Settings → Data retention → How long logs are kept. The
 * organisation's period for the trace and log tables, presets (the EU AI Act
 * logs preset among them), and each environment's shorter period. Every
 * change first asks the server what it would do (a 409 carrying the preview:
 * tables, each environment before and after, storage), shows it, and applies
 * only once confirmed. The server checks the permission, the narrowing rule
 * and applies the TTL; this screen only presents it.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { MODULE_UPGRADE_ROUTES } from "@/components/module-upgrade-panel";
import { toast } from "sonner";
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
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
// SHIELD: Settings by subscription — the EU AI Act logs preset is Compliance's.
import { useModuleAccess } from "@/features/module-access";
import {
	DAY_HOURS,
	isLogRetentionPreset,
	LOG_RETENTION_PRESET_DAYS,
	logRetentionHours,
	type LogRetentionPreset,
	type LogRetentionPreview,
} from "@/lib/platform/retention/log-retention";
import { getRequestHeaders } from "@/utils/api";
import { SELECT_CLASSES } from "../alerts/parts";
import { cn } from "@/lib/utils";

export type LogRetentionEnvironmentView = {
	databaseConfigId: string;
	name: string;
	projectName: string | null;
	overrideDays: number | null;
	appliedHours?: number | null;
	effectiveHours: number;
	euRole: boolean;
	meetsEuAiAct: boolean;
};

export type LogRetentionView = {
	organisationDays: number | null;
	/** SHIELD: plans — the most the plan keeps (SaaS, organizations created since the cutoff); null: no limit. */
	planDays?: number | null;
	defaultHours: number;
	euAiActDays: number;
	tables: string[];
	environments: LogRetentionEnvironmentView[];
	suggestEuAiAct: boolean;
};

type Outcome = { databaseConfigId: string; ok: boolean; tables: { table: string; status: string }[] };
type Pending = { url: string; body: Record<string, unknown>; preview: LogRetentionPreview; environmentName?: string };

const SECTION = "space-y-4 rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900";
const HEADING = "text-sm font-semibold text-stone-900 dark:text-stone-100";
const HELP = "text-xs text-stone-500 dark:text-stone-400";
const CALLOUT = "flex flex-col gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300";

const period = (hours: number | null | undefined) => getMessage().LOG_RETENTION_HOURS_LABEL(hours === undefined ? null : hours);
const envName = (env: { name: string; projectName: string | null }) => (env.projectName ? `${env.projectName} / ${env.name}` : env.name);

/** Environment periods the dialog offers: common choices no longer than the organisation's. */
function environmentChoices(organisationHours: number): number[] {
	return [7, 14, 30, 90, 183, 365].filter((d) => d * DAY_HOURS < organisationHours);
}

async function putLogRetention<T>(url: string, body: Record<string, unknown>): Promise<{ status: number; data?: T; err?: string; preview?: LogRetentionPreview }> {
	const response = await fetch(url, { method: "PUT", cache: "no-store", headers: getRequestHeaders({ "Content-Type": "application/json" }), body: JSON.stringify(body) });
	const json = (await response.json().catch(() => ({}))) as { data?: T; err?: string; preview?: LogRetentionPreview };
	return { status: response.status, ...json };
}

export default function LogRetentionSettings<V extends { logRetention: LogRetentionView }>({ view, canEdit, onSaved }: { view: V; canEdit: boolean; onSaved: (view: V) => void }) {
	const m = getMessage();
	const searchParams = useSearchParams();
	const log = view.logRetention;
	const [busy, setBusy] = useState(false);
	const [pending, setPending] = useState<Pending | null>(null);
	const asked = useRef(false);
	// SHIELD: Settings by subscription — without Compliance the EU AI Act logs
	// preset is not offered (the server refuses it, module_required).
	const euPreset = useModuleAccess().holds("compliance");
	const planHours = log.planDays ? log.planDays * 24 : null;
	// SHIELD: plans — the plan's days unless something shorter was chosen.
	const organisationHours = planHours === null ? logRetentionHours(log.organisationDays) : log.organisationDays === null ? planHours : Math.min(logRetentionHours(log.organisationDays), planHours);

	const finish = useCallback(
		(data: V & { applied?: Outcome[] }) => {
			if (!data.applied?.length) {
				onSaved(data);
				return;
			}
			const failed = data.applied.flatMap((o) => o.tables.filter((t) => t.status === "failed").map((t) => t.table));
			if (failed.length) toast.warning(m.LOG_RETENTION_APPLY_PARTIAL(Array.from(new Set(failed)).join(", ")));
			else toast.success(m.LOG_RETENTION_APPLIED);
			onSaved(data);
		},
		[m, onSaved]
	);

	const request = useCallback(
		async (url: string, body: Record<string, unknown>, environmentName?: string) => {
			setBusy(true);
			try {
				const res = await putLogRetention<V & { applied?: Outcome[] }>(url, body);
				if (res.status === 409 && res.preview) setPending({ url, body, preview: res.preview, environmentName });
				else if (res.status >= 200 && res.status < 300 && res.data) finish(res.data);
				else toast.error(res.err || m.LOG_RETENTION_SAVE_FAILED);
			} catch {
				toast.error(m.LOG_RETENTION_SAVE_FAILED);
			} finally {
				setBusy(false);
			}
		},
		[finish, m]
	);

	const confirm = async () => {
		if (!pending) return;
		setBusy(true);
		try {
			const res = await putLogRetention<V & { applied?: Outcome[] }>(pending.url, { ...pending.body, confirm: true });
			if (res.status >= 200 && res.status < 300 && res.data) finish(res.data);
			else toast.error(res.err || m.LOG_RETENTION_SAVE_FAILED);
		} catch {
			toast.error(m.LOG_RETENTION_SAVE_FAILED);
		} finally {
			setBusy(false);
			setPending(null);
		}
	};

	const applyPreset = useCallback((preset: LogRetentionPreset) => void request("/api/data-retention/log-retention", { preset }), [request]);

	// Arriving from the EU AI Act page or a check's gap: show the preset's effect at once.
	useEffect(() => {
		const preset = searchParams?.get("preset");
		if (asked.current || !canEdit || !isLogRetentionPreset(preset)) return;
		if (preset === "eu_ai_act_logs" && !euPreset) return;
		asked.current = true;
		applyPreset(preset);
	}, [searchParams, canEdit, applyPreset, euPreset]);

	const short = log.environments.filter((e) => e.euRole && !e.meetsEuAiAct);
	const presets: LogRetentionPreset[] = euPreset ? ["eu_ai_act_logs", "default"] : ["default"];

	return (
		<section id="log-retention" className={SECTION} aria-labelledby="retention-logs">
			<div className="space-y-1">
				<h2 id="retention-logs" className={HEADING}>
					{m.LOG_RETENTION_HEADING}
				</h2>
				<p className={HELP}>{m.LOG_RETENTION_HELP}</p>
				<p className="text-sm text-stone-800 dark:text-stone-200">{m.LOG_RETENTION_ORGANISATION(period(organisationHours), log.organisationDays === null && planHours === null)}</p>
				{log.planDays ? (
					<p className={HELP} data-testid="log-retention-plan">
						{m.LOG_RETENTION_PLAN_LIMIT(log.planDays)}{" "}
						<Link href={MODULE_UPGRADE_ROUTES.hosted} className="font-medium underline underline-offset-2">
							{m.LOG_RETENTION_PLAN_UPGRADE}
						</Link>
					</p>
				) : null}
			</div>

			{log.suggestEuAiAct && euPreset ? (
				<div className={CALLOUT} role="note">
					<p className="font-medium">{m.LOG_RETENTION_SUGGEST_TITLE}</p>
					<p>{m.LOG_RETENTION_SUGGEST_BODY(short.map(envName).join(", "))}</p>
					{canEdit ? (
						<Button size="sm" className="w-fit" disabled={busy} onClick={() => applyPreset("eu_ai_act_logs")}>
							{m.LOG_RETENTION_SUGGEST_ACTION}
						</Button>
					) : (
						<p className={HELP}>{m.DATA_RETENTION_READ_ONLY}</p>
					)}
				</div>
			) : null}

			<div className="space-y-2">
				<p className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.LOG_RETENTION_PRESETS_LABEL}</p>
				<ul className="grid gap-2 sm:grid-cols-2">
					{presets.map((preset) => {
						const days = LOG_RETENTION_PRESET_DAYS[preset];
						const active = log.organisationDays === days;
						return (
							<li key={preset} className="flex flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800">
								<p className="text-sm font-medium text-stone-800 dark:text-stone-200">{preset === "eu_ai_act_logs" ? m.LOG_RETENTION_PRESET_EU : m.LOG_RETENTION_PRESET_DEFAULT}</p>
								<p className={HELP}>{preset === "eu_ai_act_logs" ? m.LOG_RETENTION_PRESET_EU_HELP(log.euAiActDays) : m.LOG_RETENTION_PRESET_DEFAULT_HELP(period(log.defaultHours))}</p>
								{active ? (
									<span className="w-fit rounded-sm bg-stone-100 px-1.5 py-0.5 text-xs text-stone-700 dark:bg-stone-800 dark:text-stone-300">{m.LOG_RETENTION_PRESET_ACTIVE}</span>
								) : canEdit ? (
									<Button size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => applyPreset(preset)}>
										{m.LOG_RETENTION_CONFIRM_ACCEPT}
									</Button>
								) : null}
							</li>
						);
					})}
				</ul>
			</div>

			{log.environments.length ? (
				<ul className="divide-y divide-stone-200 dark:divide-stone-800">
					{log.environments.map((env) => (
						<EnvironmentLogRow key={env.databaseConfigId} env={env} organisationHours={organisationHours} canEdit={canEdit} busy={busy} onChange={request} />
					))}
				</ul>
			) : null}

			<AlertDialog open={pending !== null} onOpenChange={(open) => !open && !busy && setPending(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{m.LOG_RETENTION_PREVIEW_TITLE}</AlertDialogTitle>
						<AlertDialogDescription>
							{pending?.environmentName
								? m.LOG_RETENTION_PREVIEW_ENV_BODY(pending.environmentName)
								: pending
									? m.LOG_RETENTION_PREVIEW_BODY(period(pending.preview.beforeHours), period(pending.preview.afterHours))
									: null}
						</AlertDialogDescription>
					</AlertDialogHeader>
					{pending ? <PreviewDetails preview={pending.preview} /> : null}
					<AlertDialogFooter>
						<AlertDialogCancel disabled={busy}>{m.DATA_RETENTION_CANCEL}</AlertDialogCancel>
						<AlertDialogAction disabled={busy} onClick={() => void confirm()}>
							{m.LOG_RETENTION_CONFIRM_ACCEPT}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</section>
	);
}

function PreviewDetails({ preview }: { preview: LogRetentionPreview }) {
	const m = getMessage();
	const deletes = preview.environments.some((e) => e.deletes);
	const longer = preview.environments.some((e) => e.afterHours > (typeof e.appliedHours === "number" ? e.appliedHours : e.beforeHours));
	return (
		<div className="space-y-3 text-sm text-stone-700 dark:text-stone-300">
			<div>
				<p className="text-xs font-medium">{m.LOG_RETENTION_PREVIEW_TABLES}</p>
				<p className="font-mono text-xs">{preview.tables.join(", ")}</p>
			</div>
			{preview.environments.length ? (
				<div>
					<p className="text-xs font-medium">{m.LOG_RETENTION_PREVIEW_ENVIRONMENTS}</p>
					<ul className="max-h-48 space-y-1 overflow-y-auto">
						{preview.environments.map((e) => (
							<li key={e.databaseConfigId} className="flex flex-wrap justify-between gap-2 text-xs">
								<span className="truncate">{envName(e)}</span>
								<span>
									{m.LOG_RETENTION_PREVIEW_ROW(period(typeof e.appliedHours === "number" ? e.appliedHours : e.beforeHours), period(e.afterHours))}
									{e.narrowed ? ` (${m.LOG_RETENTION_ENV_NARROWED})` : ""}
								</span>
							</li>
						))}
					</ul>
				</div>
			) : null}
			<ul className="list-disc space-y-1 pl-5 text-xs">
				{longer ? <li>{m.LOG_RETENTION_PREVIEW_STORAGE_MORE(Math.max(preview.storageFactor, 1))}</li> : null}
				{longer ? <li>{m.LOG_RETENTION_PREVIEW_KEEPS}</li> : null}
				{deletes ? <li>{m.LOG_RETENTION_PREVIEW_STORAGE_LESS}</li> : null}
				{deletes ? <li>{m.LOG_RETENTION_PREVIEW_DELETES}</li> : null}
				<li>{m.LOG_RETENTION_PREVIEW_CONTENT}</li>
				<li>{m.LOG_RETENTION_PREVIEW_HOLDS}</li>
			</ul>
		</div>
	);
}

const FOLLOW = "";

function EnvironmentLogRow({
	env,
	organisationHours,
	canEdit,
	busy,
	onChange,
}: {
	env: LogRetentionEnvironmentView;
	organisationHours: number;
	canEdit: boolean;
	busy: boolean;
	onChange: (url: string, body: Record<string, unknown>, environmentName?: string) => Promise<void>;
}) {
	const m = getMessage();
	const [value, setValue] = useState(env.overrideDays === null ? FOLLOW : String(env.overrideDays));
	useEffect(() => setValue(env.overrideDays === null ? FOLLOW : String(env.overrideDays)), [env.overrideDays]);
	const choices = environmentChoices(organisationHours);
	if (env.overrideDays !== null && !choices.includes(env.overrideDays)) choices.push(env.overrideDays);
	const notApplied = env.appliedHours !== undefined && env.appliedHours !== env.effectiveHours;
	const id = `log-retention-${env.databaseConfigId}`;
	return (
		<li className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
			<div className="min-w-0">
				<p className="truncate font-medium text-stone-800 dark:text-stone-200">{envName(env)}</p>
				<p className={HELP}>
					{m.LOG_RETENTION_ENV_EFFECTIVE(period(env.effectiveHours))}
					{env.overrideDays !== null ? ` (${m.LOG_RETENTION_ENV_NARROWED})` : ""}
					{env.euRole ? ` · ${env.meetsEuAiAct ? m.LOG_RETENTION_EU_MEETS : m.LOG_RETENTION_EU_SHORT}` : ""}
				</p>
				{notApplied ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.LOG_RETENTION_ENV_NOT_APPLIED(period(env.appliedHours))}</p> : null}
			</div>
			{canEdit ? (
				<div className="flex items-center gap-2">
					<label htmlFor={id} className="sr-only">
						{m.LOG_RETENTION_ENV_LABEL}
					</label>
					<select id={id} className={cn(SELECT_CLASSES, "w-56")} value={value} disabled={busy} onChange={(e) => setValue(e.target.value)}>
						<option value={FOLLOW}>{m.LOG_RETENTION_ENV_FOLLOW(period(organisationHours))}</option>
						{choices
							.sort((a, b) => a - b)
							.map((d) => (
								<option key={d} value={String(d)}>
									{period(d * DAY_HOURS)}
								</option>
							))}
					</select>
					<Button
						size="sm"
						variant="outline"
						disabled={busy}
						onClick={() =>
							void onChange(`/api/data-retention/environments/${encodeURIComponent(env.databaseConfigId)}/log-retention`, { days: value === FOLLOW ? null : Number(value) }, envName(env))
						}
					>
						{m.LOG_RETENTION_ENV_APPLY}
					</Button>
				</div>
			) : null}
		</li>
	);
}
