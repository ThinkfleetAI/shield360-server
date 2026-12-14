"use client";

// SHIELD: AI governance rules — the rules engine for AI cost and usage
// governance. Each rule targets an entity (app, agent, person, team, repo) and
// enforces a constraint: which models are allowed, how much can be spent, a
// kill switch that blocks all AI use, or a usage quota per period.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Ban, DollarSign, Gauge, Pencil, Plus, Shield, Trash2, Zap } from "lucide-react";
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
import { Empty, Failed, Forbidden, Loading, SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import { cn } from "@/lib/utils";
import { useScopeKey } from "@/components/(playground)/alerts/parts";

// ------------------------------------------------------------------ types

export type GovernanceRuleType = "model_restriction" | "spend_limit" | "kill_switch" | "usage_quota";
export type GovernanceEntityType = "app" | "agent" | "person" | "team" | "repo";
export type GovernanceAction = "warn" | "throttle" | "block";
export type GovernancePeriod = "hour" | "day" | "week" | "month";

export interface GovernanceRule {
	id: string;
	name: string;
	type: GovernanceRuleType;
	entityType: GovernanceEntityType;
	entityValue: string;
	entityLabel: string | null;
	action: GovernanceAction;
	enabled: boolean;
	createdAt: string;
	updatedAt: string;
	// model_restriction
	allowedModels?: string[];
	blockedProviders?: string[];
	// spend_limit
	spendLimitCents?: number;
	spendPeriod?: GovernancePeriod;
	// usage_quota
	quotaLimit?: number;
	quotaPeriod?: GovernancePeriod;
}

export interface GovernanceRuleList {
	canManage: boolean;
	rules: GovernanceRule[];
}

// ------------------------------------------------------------------ data

class GovApiError extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

async function govApi<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, {
		...init,
		cache: "no-store",
		headers: getRequestHeaders(init?.body ? { "Content-Type": "application/json" } : undefined),
	});
	const body = (await response.json().catch(() => ({}))) as { data?: T; err?: string };
	if (!response.ok) throw new GovApiError(body.err || "Failed to load governance rules.", response.status);
	return body.data as T;
}

type Load<T> =
	| { state: "loading" }
	| { state: "forbidden"; message: string }
	| { state: "error"; message: string }
	| { state: "ready"; data: T };

function useGovernanceRules(): [Load<GovernanceRuleList>, () => void, (update: (current: GovernanceRuleList) => GovernanceRuleList) => void] {
	const scopeKey = useScopeKey();
	const [load, setLoad] = useState<Load<GovernanceRuleList>>({ state: "loading" });
	const latest = useRef(0);

	const fetchNow = useCallback(() => {
		if (scopeKey === null) return;
		const id = ++latest.current;
		setLoad({ state: "loading" });
		govApi<GovernanceRuleList>("/api/costs/governance-rules")
			.then((data) => id === latest.current && setLoad({ state: "ready", data }))
			.catch((err: unknown) => {
				if (id !== latest.current) return;
				const message = err instanceof Error ? err.message : "Failed to load governance rules.";
				setLoad(err instanceof GovApiError && err.status === 403 ? { state: "forbidden", message } : { state: "error", message });
			});
	}, [scopeKey]);

	useEffect(() => {
		fetchNow();
	}, [fetchNow]);

	const update = useCallback((fn: (current: GovernanceRuleList) => GovernanceRuleList) => {
		setLoad((current) => (current.state === "ready" ? { state: "ready", data: fn(current.data) } : current));
	}, []);

	return [load, fetchNow, update];
}

// ------------------------------------------------------------------ labels

const RULE_TYPE_LABELS: Record<GovernanceRuleType, string> = {
	model_restriction: "Model restriction",
	spend_limit: "Spend limit",
	kill_switch: "Kill switch",
	usage_quota: "Usage quota",
};

const RULE_TYPE_ICONS: Record<GovernanceRuleType, typeof Shield> = {
	model_restriction: Shield,
	spend_limit: DollarSign,
	kill_switch: Ban,
	usage_quota: Gauge,
};

const RULE_TYPE_TONES: Record<GovernanceRuleType, string> = {
	model_restriction: "text-sky-700 dark:text-sky-400",
	spend_limit: "text-amber-700 dark:text-amber-400",
	kill_switch: "text-red-700 dark:text-red-400",
	usage_quota: "text-violet-700 dark:text-violet-400",
};

const ACTION_LABELS: Record<GovernanceAction, string> = {
	warn: "Warn",
	throttle: "Throttle",
	block: "Block",
};

const ACTION_TONES: Record<GovernanceAction, string> = {
	warn: "text-amber-700 dark:text-amber-400",
	throttle: "text-orange-700 dark:text-orange-400",
	block: "text-red-700 dark:text-red-400",
};

const ENTITY_LABELS: Record<GovernanceEntityType, string> = {
	app: "Application",
	agent: "Agent",
	person: "Person",
	team: "Team",
	repo: "Repository",
};

const PERIOD_LABELS: Record<GovernancePeriod, string> = {
	hour: "per hour",
	day: "per day",
	week: "per week",
	month: "per month",
};

function formatCents(cents: number): string {
	return `$${(cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// ------------------------------------------------------------------ rule row

function RuleRow({
	rule,
	canManage,
	onEdit,
	onDelete,
	onToggle,
}: {
	rule: GovernanceRule;
	canManage: boolean;
	onEdit: () => void;
	onDelete: () => void;
	onToggle: (enabled: boolean) => void;
}) {
	const Icon = RULE_TYPE_ICONS[rule.type];
	const detail = useMemo(() => {
		switch (rule.type) {
			case "spend_limit":
				return rule.spendLimitCents != null && rule.spendPeriod
					? `${formatCents(rule.spendLimitCents)} ${PERIOD_LABELS[rule.spendPeriod]}`
					: null;
			case "usage_quota":
				return rule.quotaLimit != null && rule.quotaPeriod
					? `${rule.quotaLimit.toLocaleString()} requests ${PERIOD_LABELS[rule.quotaPeriod]}`
					: null;
			case "model_restriction":
				if (rule.blockedProviders?.length) return `Blocked: ${rule.blockedProviders.join(", ")}`;
				if (rule.allowedModels?.length) return `Allowed: ${rule.allowedModels.join(", ")}`;
				return null;
			case "kill_switch":
				return "All AI usage blocked";
			default:
				return null;
		}
	}, [rule]);

	return (
		<li className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
			<div className={cn("shrink-0", RULE_TYPE_TONES[rule.type])}>
				<Icon className="h-4 w-4" aria-hidden />
			</div>
			<div className="min-w-0 flex-1 space-y-0.5">
				<p className="font-medium text-stone-900 dark:text-stone-100">{rule.name}</p>
				<p className="text-xs text-stone-500 dark:text-stone-400">
					<span className={cn("font-medium", RULE_TYPE_TONES[rule.type])}>{RULE_TYPE_LABELS[rule.type]}</span>
					{" · "}
					{ENTITY_LABELS[rule.entityType]}: {rule.entityLabel || rule.entityValue}
					{detail ? ` · ${detail}` : ""}
					{" · "}
					<span className={cn("font-medium", ACTION_TONES[rule.action])}>{ACTION_LABELS[rule.action]}</span>
					{!rule.enabled ? " · Paused" : ""}
				</p>
			</div>
			{canManage ? (
				<div className="flex shrink-0 items-center gap-2">
					<Switch checked={rule.enabled} onCheckedChange={onToggle} aria-label={`Enable ${rule.name}`} />
					<DemoReadOnly>
						<Button size="sm" variant="ghost" onClick={onEdit} aria-label={`Edit ${rule.name}`}>
							<Pencil className="h-3.5 w-3.5" aria-hidden />
						</Button>
					</DemoReadOnly>
					<DemoReadOnly>
						<Button size="sm" variant="ghost" onClick={onDelete} aria-label={`Delete ${rule.name}`}>
							<Trash2 className="h-3.5 w-3.5" aria-hidden />
						</Button>
					</DemoReadOnly>
				</div>
			) : null}
		</li>
	);
}

// ------------------------------------------------------------------ filter

function TypeFilter({ active, onToggle }: { active: Set<GovernanceRuleType>; onToggle: (type: GovernanceRuleType) => void }) {
	return (
		<div className="flex flex-wrap items-center gap-1.5">
			{(Object.keys(RULE_TYPE_LABELS) as GovernanceRuleType[]).map((type) => {
				const Icon = RULE_TYPE_ICONS[type];
				const isActive = active.has(type);
				return (
					<button
						key={type}
						type="button"
						onClick={() => onToggle(type)}
						aria-pressed={isActive}
						className={cn(
							"inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium transition",
							isActive
								? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
								: "border-stone-200 bg-stone-50 text-stone-500 hover:bg-stone-100 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-400 dark:hover:bg-stone-800"
						)}
					>
						<Icon className="h-3 w-3" aria-hidden />
						{RULE_TYPE_LABELS[type]}
					</button>
				);
			})}
		</div>
	);
}

// ------------------------------------------------------------------ dialog

type Draft = {
	name: string;
	type: GovernanceRuleType;
	entityType: GovernanceEntityType;
	entityValue: string;
	entityLabel: string;
	action: GovernanceAction;
	enabled: boolean;
	allowedModels: string;
	blockedProviders: string;
	spendLimitDollars: string;
	spendPeriod: GovernancePeriod;
	quotaLimit: string;
	quotaPeriod: GovernancePeriod;
};

function emptyDraft(): Draft {
	return {
		name: "",
		type: "spend_limit",
		entityType: "agent",
		entityValue: "",
		entityLabel: "",
		action: "block",
		enabled: true,
		allowedModels: "",
		blockedProviders: "",
		spendLimitDollars: "",
		spendPeriod: "month",
		quotaLimit: "",
		quotaPeriod: "day",
	};
}

function draftOf(rule: GovernanceRule): Draft {
	return {
		name: rule.name,
		type: rule.type,
		entityType: rule.entityType,
		entityValue: rule.entityValue,
		entityLabel: rule.entityLabel || "",
		action: rule.action,
		enabled: rule.enabled,
		allowedModels: rule.allowedModels?.join(", ") || "",
		blockedProviders: rule.blockedProviders?.join(", ") || "",
		spendLimitDollars: rule.spendLimitCents != null ? (rule.spendLimitCents / 100).toString() : "",
		spendPeriod: rule.spendPeriod || "month",
		quotaLimit: rule.quotaLimit?.toString() || "",
		quotaPeriod: rule.quotaPeriod || "day",
	};
}

function RuleDialog({
	open,
	editing,
	onSave,
	onClose,
}: {
	open: boolean;
	editing: GovernanceRule | null;
	onSave: (body: string, id: string | null) => Promise<void>;
	onClose: () => void;
}) {
	const m = getMessage();
	const [draft, setDraft] = useState<Draft>(emptyDraft);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		if (open) setDraft(editing ? draftOf(editing) : emptyDraft());
	}, [open, editing]);

	const patch = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));

	const submit = async () => {
		setBusy(true);
		try {
			const payload: Record<string, unknown> = {
				name: draft.name.trim(),
				type: draft.type,
				entityType: draft.entityType,
				entityValue: draft.entityValue.trim(),
				entityLabel: draft.entityLabel.trim() || null,
				action: draft.action,
				enabled: draft.enabled,
			};
			if (draft.type === "model_restriction") {
				payload.allowedModels = draft.allowedModels
					.split(",")
					.map((s) => s.trim())
					.filter(Boolean);
				payload.blockedProviders = draft.blockedProviders
					.split(",")
					.map((s) => s.trim())
					.filter(Boolean);
			}
			if (draft.type === "spend_limit") {
				const dollars = parseFloat(draft.spendLimitDollars);
				payload.spendLimitCents = isNaN(dollars) ? 0 : Math.round(dollars * 100);
				payload.spendPeriod = draft.spendPeriod;
			}
			if (draft.type === "usage_quota") {
				payload.quotaLimit = parseInt(draft.quotaLimit, 10) || 0;
				payload.quotaPeriod = draft.quotaPeriod;
			}
			await onSave(JSON.stringify(payload), editing?.id ?? null);
		} finally {
			setBusy(false);
		}
	};

	const valid = draft.name.trim().length > 0 && draft.entityValue.trim().length > 0;

	return (
		<Dialog open={open} onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{editing ? m.GOV_RULES_EDIT : m.GOV_RULES_ADD}</DialogTitle>
					<DialogDescription>{m.GOV_RULES_DIALOG_DESC}</DialogDescription>
				</DialogHeader>

				<div className="space-y-4 py-2">
					{/* Rule name */}
					<label className="space-y-1">
						<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.GOV_RULES_NAME}</span>
						<Input value={draft.name} onChange={(e) => patch("name", e.target.value)} placeholder="e.g. Block GPT-4 for interns" className="h-9" />
					</label>

					{/* Rule type */}
					<label className="space-y-1">
						<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.GOV_RULES_TYPE}</span>
						<select
							className={cn(SELECT_CLASSES, "h-9 w-full")}
							value={draft.type}
							onChange={(e) => patch("type", e.target.value as GovernanceRuleType)}
							disabled={!!editing}
						>
							{(Object.keys(RULE_TYPE_LABELS) as GovernanceRuleType[]).map((type) => (
								<option key={type} value={type}>
									{RULE_TYPE_LABELS[type]}
								</option>
							))}
						</select>
					</label>

					{/* Entity */}
					<div className="grid gap-3 sm:grid-cols-2">
						<label className="space-y-1">
							<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.GOV_RULES_ENTITY_TYPE}</span>
							<select
								className={cn(SELECT_CLASSES, "h-9 w-full")}
								value={draft.entityType}
								onChange={(e) => patch("entityType", e.target.value as GovernanceEntityType)}
							>
								{(Object.keys(ENTITY_LABELS) as GovernanceEntityType[]).map((et) => (
									<option key={et} value={et}>
										{ENTITY_LABELS[et]}
									</option>
								))}
							</select>
						</label>
						<label className="space-y-1">
							<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.GOV_RULES_ENTITY_VALUE}</span>
							<Input
								value={draft.entityValue}
								onChange={(e) => patch("entityValue", e.target.value)}
								placeholder={draft.entityType === "repo" ? "org/repo-name" : "name or *"}
								className="h-9"
							/>
						</label>
					</div>

					{/* Type-specific fields */}
					{draft.type === "model_restriction" && (
						<>
							<label className="space-y-1">
								<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.GOV_RULES_ALLOWED_MODELS}</span>
								<Input
									value={draft.allowedModels}
									onChange={(e) => patch("allowedModels", e.target.value)}
									placeholder="claude-sonnet-4-20250514, gpt-4o (comma-separated, blank = all)"
									className="h-9"
								/>
							</label>
							<label className="space-y-1">
								<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.GOV_RULES_BLOCKED_PROVIDERS}</span>
								<Input
									value={draft.blockedProviders}
									onChange={(e) => patch("blockedProviders", e.target.value)}
									placeholder="openai, mistral (comma-separated)"
									className="h-9"
								/>
							</label>
						</>
					)}

					{draft.type === "spend_limit" && (
						<div className="grid gap-3 sm:grid-cols-2">
							<label className="space-y-1">
								<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.GOV_RULES_SPEND_LIMIT}</span>
								<Input
									type="number"
									min="0"
									step="0.01"
									value={draft.spendLimitDollars}
									onChange={(e) => patch("spendLimitDollars", e.target.value)}
									placeholder="500.00"
									className="h-9"
								/>
							</label>
							<label className="space-y-1">
								<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.GOV_RULES_PERIOD}</span>
								<select
									className={cn(SELECT_CLASSES, "h-9 w-full")}
									value={draft.spendPeriod}
									onChange={(e) => patch("spendPeriod", e.target.value as GovernancePeriod)}
								>
									{(Object.keys(PERIOD_LABELS) as GovernancePeriod[]).map((p) => (
										<option key={p} value={p}>
											{PERIOD_LABELS[p]}
										</option>
									))}
								</select>
							</label>
						</div>
					)}

					{draft.type === "usage_quota" && (
						<div className="grid gap-3 sm:grid-cols-2">
							<label className="space-y-1">
								<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.GOV_RULES_QUOTA_LIMIT}</span>
								<Input
									type="number"
									min="0"
									step="1"
									value={draft.quotaLimit}
									onChange={(e) => patch("quotaLimit", e.target.value)}
									placeholder="1000"
									className="h-9"
								/>
							</label>
							<label className="space-y-1">
								<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.GOV_RULES_PERIOD}</span>
								<select
									className={cn(SELECT_CLASSES, "h-9 w-full")}
									value={draft.quotaPeriod}
									onChange={(e) => patch("quotaPeriod", e.target.value as GovernancePeriod)}
								>
									{(Object.keys(PERIOD_LABELS) as GovernancePeriod[]).map((p) => (
										<option key={p} value={p}>
											{PERIOD_LABELS[p]}
										</option>
									))}
								</select>
							</label>
						</div>
					)}

					{draft.type === "kill_switch" && (
						<div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
							<div className="flex items-center gap-2">
								<Ban className="h-4 w-4 shrink-0" aria-hidden />
								<p>{m.GOV_RULES_KILL_WARNING}</p>
							</div>
						</div>
					)}

					{/* Enforcement action */}
					<label className="space-y-1">
						<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.GOV_RULES_ACTION}</span>
						<select
							className={cn(SELECT_CLASSES, "h-9 w-full")}
							value={draft.action}
							onChange={(e) => patch("action", e.target.value as GovernanceAction)}
						>
							{(Object.keys(ACTION_LABELS) as GovernanceAction[]).map((a) => (
								<option key={a} value={a}>
									{ACTION_LABELS[a]}
								</option>
							))}
						</select>
					</label>

					{/* Enabled */}
					<label className="flex items-center gap-2 text-xs text-stone-700 dark:text-stone-300">
						<Switch checked={draft.enabled} onCheckedChange={(v) => patch("enabled", v)} />
						Enabled
					</label>
				</div>

				<DialogFooter>
					<Button variant="outline" onClick={onClose}>
						Cancel
					</Button>
					<Button onClick={submit} disabled={busy || !valid}>
						{busy ? "Saving…" : m.GOV_RULES_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

// --------------------------------------------------------------- main

export default function GovernanceRules() {
	const m = getMessage();
	const [list, reload, update] = useGovernanceRules();
	const [dialog, setDialog] = useState<{ rule: GovernanceRule | null } | null>(null);
	const [deleting, setDeleting] = useState<GovernanceRule | null>(null);
	const [busy, setBusy] = useState(false);
	const [filters, setFilters] = useState<Set<GovernanceRuleType>>(new Set());

	const toggleFilter = useCallback((type: GovernanceRuleType) => {
		setFilters((prev) => {
			const next = new Set(prev);
			if (next.has(type)) next.delete(type);
			else next.add(type);
			return next;
		});
	}, []);

	const save = async (body: string, id: string | null) => {
		const url = id ? `/api/costs/governance-rules/${id}` : "/api/costs/governance-rules";
		const method = id ? "PUT" : "POST";
		const result = await govApi<GovernanceRule>(url, { method, body });
		update((current) => ({
			...current,
			rules: current.rules.some((r) => r.id === result.id) ? current.rules.map((r) => (r.id === result.id ? result : r)) : [...current.rules, result],
		}));
		toast.success(m.GOV_RULES_SAVED);
		setDialog(null);
	};

	const remove = async () => {
		if (!deleting) return;
		setBusy(true);
		try {
			await govApi(`/api/costs/governance-rules/${deleting.id}`, { method: "DELETE" });
			update((current) => ({ ...current, rules: current.rules.filter((r) => r.id !== deleting.id) }));
			toast.success(m.GOV_RULES_DELETED);
			setDeleting(null);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed to delete rule.");
		} finally {
			setBusy(false);
		}
	};

	const toggle = async (rule: GovernanceRule, enabled: boolean) => {
		try {
			const result = await govApi<GovernanceRule>(`/api/costs/governance-rules/${rule.id}`, {
				method: "PUT",
				body: JSON.stringify({ ...rule, enabled }),
			});
			update((current) => ({
				...current,
				rules: current.rules.map((r) => (r.id === result.id ? result : r)),
			}));
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed to update rule.");
		}
	};

	if (list.state === "loading") return <Loading />;
	if (list.state === "forbidden") return <Forbidden message={list.message} />;
	if (list.state === "error") return <Failed message={list.message} onRetry={reload} />;

	const { canManage, rules } = list.data;
	const filtered = filters.size === 0 ? rules : rules.filter((r) => filters.has(r.type));

	const addButton = canManage ? (
		<DemoReadOnly>
			<Button size="sm" onClick={() => setDialog({ rule: null })}>
				<Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
				{m.GOV_RULES_ADD}
			</Button>
		</DemoReadOnly>
	) : null;

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="max-w-2xl space-y-2">
					<TypeFilter active={filters} onToggle={toggleFilter} />
				</div>
				{rules.length ? addButton : null}
			</div>

			{!rules.length ? (
				<Empty action={addButton}>{m.GOV_RULES_EMPTY}</Empty>
			) : !filtered.length ? (
				<Empty>{m.GOV_RULES_EMPTY_FILTERED}</Empty>
			) : (
				<ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
					{filtered.map((rule) => (
						<RuleRow
							key={rule.id}
							rule={rule}
							canManage={canManage}
							onEdit={() => setDialog({ rule })}
							onDelete={() => setDeleting(rule)}
							onToggle={(enabled) => toggle(rule, enabled)}
						/>
					))}
				</ul>
			)}

			<RuleDialog open={!!dialog} editing={dialog?.rule ?? null} onSave={save} onClose={() => setDialog(null)} />

			<AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{m.GOV_RULES_DELETE}</AlertDialogTitle>
						<AlertDialogDescription>{m.GOV_RULES_DELETE_CONFIRM}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{m.CANCEL}</AlertDialogCancel>
						<AlertDialogAction onClick={remove} disabled={busy}>
							{m.GOV_RULES_DELETE}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}
