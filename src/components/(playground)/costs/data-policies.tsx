"use client";

/**
 * AI Controls → Data policies.
 *
 * Per-entity sensitive data controls: which data kinds each application, agent
 * or person may touch in AI prompts and responses. Each policy sets a default
 * action (allow / warn / mask / block) and optional overrides per data kind.
 * When no entity policy exists the environment's default applies.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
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
import { AI_GUARD_KINDS, type AiGuardAction, type AiGuardKind } from "@/lib/platform/collector/ai-guard";
import { DATA_POLICY_ENTITY_LABELS, DATA_POLICY_ENTITY_TYPES, type DataPolicy, type DataPolicyEntityType, type DataPolicyList } from "@/lib/budgets/data-policy";
import { getRequestHeaders } from "@/utils/api";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import { cn } from "@/lib/utils";
import { useScopeKey } from "@/components/(playground)/alerts/parts";

// ------------------------------------------------------------------ data

class DataPolicyApiError extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

async function dataPolicyApi<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, {
		...init,
		cache: "no-store",
		headers: getRequestHeaders(init?.body ? { "Content-Type": "application/json" } : undefined),
	});
	const body = (await response.json().catch(() => ({}))) as { data?: T; err?: string };
	if (!response.ok) throw new DataPolicyApiError(body.err || "Failed to load data policies.", response.status);
	return body.data as T;
}

type Load<T> =
	| { state: "loading" }
	| { state: "forbidden"; message: string }
	| { state: "error"; message: string }
	| { state: "ready"; data: T };

function useDataPolicies(): [Load<DataPolicyList>, () => void, (update: (current: DataPolicyList) => DataPolicyList) => void] {
	const scopeKey = useScopeKey();
	const [load, setLoad] = useState<Load<DataPolicyList>>({ state: "loading" });
	const latest = useRef(0);

	const fetchNow = useCallback(() => {
		if (scopeKey === null) return;
		const id = ++latest.current;
		setLoad({ state: "loading" });
		dataPolicyApi<DataPolicyList>("/api/budgets/data-policies")
			.then((data) => id === latest.current && setLoad({ state: "ready", data }))
			.catch((err: unknown) => {
				if (id !== latest.current) return;
				const message = err instanceof Error ? err.message : "Failed to load data policies.";
				setLoad(err instanceof DataPolicyApiError && err.status === 403 ? { state: "forbidden", message } : { state: "error", message });
			});
	}, [scopeKey]);

	useEffect(() => {
		fetchNow();
	}, [fetchNow]);

	const update = useCallback((fn: (current: DataPolicyList) => DataPolicyList) => {
		setLoad((current) => (current.state === "ready" ? { state: "ready", data: fn(current.data) } : current));
	}, []);

	return [load, fetchNow, update];
}

// ------------------------------------------------------------------ labels

const ACTION_LABELS: Record<AiGuardAction, string> = { off: "Allow", warn: "Warn", mask: "Mask", block: "Block" };
const ACTION_TONE: Record<AiGuardAction, string> = {
	off: "text-emerald-700 dark:text-emerald-400",
	warn: "text-amber-700 dark:text-amber-400",
	mask: "text-sky-700 dark:text-sky-400",
	block: "text-red-700 dark:text-red-400",
};

const KIND_LABELS: Record<AiGuardKind, string> = {
	api_key: "API key",
	private_key: "Private key",
	password: "Password",
	connection_string: "Connection string",
	ssn: "SSN",
	payment_card: "Payment card",
	token: "Token",
	cloud_credential: "Cloud credential",
	email: "Email",
	phone: "Phone",
	iban: "IBAN",
	ip_address: "IP address",
};

// ------------------------------------------------------------------ row

function PolicyRow({
	policy,
	canManage,
	onEdit,
	onDelete,
	onToggle,
}: {
	policy: DataPolicy;
	canManage: boolean;
	onEdit: () => void;
	onDelete: () => void;
	onToggle: (enabled: boolean) => void;
}) {
	const overrideCount = Object.keys(policy.kindOverrides).length;
	return (
		<li className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
			<div className="min-w-0 flex-1 space-y-0.5">
				<p className="font-medium text-stone-900 dark:text-stone-100">
					<span className="text-xs font-normal text-stone-500 dark:text-stone-400">{DATA_POLICY_ENTITY_LABELS[policy.entityType]}: </span>
					{policy.entityLabel || policy.entityValue}
				</p>
				<p className="text-xs text-stone-500 dark:text-stone-400">
					Default: <span className={cn("font-medium", ACTION_TONE[policy.defaultAction])}>{ACTION_LABELS[policy.defaultAction]}</span>
					{overrideCount > 0 ? ` · ${overrideCount} ${overrideCount === 1 ? "override" : "overrides"}` : ""}
					{!policy.enabled ? " · Paused" : ""}
				</p>
			</div>
			{canManage ? (
				<div className="flex shrink-0 items-center gap-2">
					<Switch checked={policy.enabled} onCheckedChange={onToggle} aria-label={`Enable ${policy.entityLabel || policy.entityValue}`} />
					<DemoReadOnly>
						<Button size="sm" variant="ghost" onClick={onEdit} aria-label={`Edit ${policy.entityLabel || policy.entityValue}`}>
							<Pencil className="h-3.5 w-3.5" aria-hidden />
						</Button>
					</DemoReadOnly>
					<DemoReadOnly>
						<Button size="sm" variant="ghost" onClick={onDelete} aria-label={`Delete ${policy.entityLabel || policy.entityValue}`}>
							<Trash2 className="h-3.5 w-3.5" aria-hidden />
						</Button>
					</DemoReadOnly>
				</div>
			) : null}
		</li>
	);
}

// ------------------------------------------------------------------ dialog

type Draft = {
	entityType: DataPolicyEntityType;
	entityValue: string;
	entityLabel: string;
	defaultAction: AiGuardAction;
	kindOverrides: Partial<Record<AiGuardKind, AiGuardAction>>;
	enabled: boolean;
};

function emptyDraft(): Draft {
	return { entityType: "app", entityValue: "", entityLabel: "", defaultAction: "block", kindOverrides: {}, enabled: true };
}

function draftOf(policy: DataPolicy): Draft {
	return {
		entityType: policy.entityType,
		entityValue: policy.entityValue,
		entityLabel: policy.entityLabel || "",
		defaultAction: policy.defaultAction,
		kindOverrides: { ...policy.kindOverrides },
		enabled: policy.enabled,
	};
}

function ActionSelect({ value, onChange, className }: { value: AiGuardAction; onChange: (action: AiGuardAction) => void; className?: string }) {
	return (
		<select className={cn(SELECT_CLASSES, "h-8 text-xs", className)} value={value} onChange={(e) => onChange(e.target.value as AiGuardAction)}>
			{(["off", "warn", "mask", "block"] as const).map((action) => (
				<option key={action} value={action}>
					{ACTION_LABELS[action]}
				</option>
			))}
		</select>
	);
}

function PolicyDialog({
	open,
	editing,
	onSave,
	onClose,
}: {
	open: boolean;
	editing: DataPolicy | null;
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

	const setOverride = (kind: AiGuardKind, action: AiGuardAction | "inherit") => {
		setDraft((d) => {
			const next = { ...d.kindOverrides };
			if (action === "inherit") delete next[kind];
			else next[kind] = action;
			return { ...d, kindOverrides: next };
		});
	};

	const submit = async () => {
		setBusy(true);
		try {
			await onSave(
				JSON.stringify({
					entityType: draft.entityType,
					entityValue: draft.entityValue.trim(),
					entityLabel: draft.entityLabel.trim() || null,
					defaultAction: draft.defaultAction,
					kindOverrides: draft.kindOverrides,
					enabled: draft.enabled,
				}),
				editing?.id ?? null
			);
		} finally {
			setBusy(false);
		}
	};

	const valid = draft.entityValue.trim().length > 0;

	return (
		<Dialog open={open} onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{editing ? "Edit data policy" : m.AI_CONTROLS_DATA_ADD}</DialogTitle>
					<DialogDescription>{m.AI_CONTROLS_DATA_SUBTITLE}</DialogDescription>
				</DialogHeader>

				<div className="space-y-4 py-2">
					{/* Entity type and value */}
					<div className="grid gap-3 sm:grid-cols-2">
						<label className="space-y-1">
							<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.AI_CONTROLS_DATA_ENTITY_TYPE}</span>
							<select
								className={cn(SELECT_CLASSES, "h-9 w-full")}
								value={draft.entityType}
								onChange={(e) => patch("entityType", e.target.value as DataPolicyEntityType)}
								disabled={!!editing}
							>
								{DATA_POLICY_ENTITY_TYPES.map((type) => (
									<option key={type} value={type}>
										{DATA_POLICY_ENTITY_LABELS[type]}
									</option>
								))}
							</select>
						</label>
						<label className="space-y-1">
							<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.AI_CONTROLS_DATA_ENTITY_VALUE}</span>
							<Input
								value={draft.entityValue}
								onChange={(e) => patch("entityValue", e.target.value)}
								placeholder={draft.entityType === "app" ? "my-service" : draft.entityType === "agent" ? "agent-name" : "name"}
								disabled={!!editing}
								className="h-9"
							/>
						</label>
					</div>

					{/* Default action */}
					<label className="space-y-1">
						<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.AI_CONTROLS_DATA_DEFAULT_ACTION}</span>
						<ActionSelect value={draft.defaultAction} onChange={(a) => patch("defaultAction", a)} className="w-full" />
					</label>

					{/* Kind overrides */}
					<div className="space-y-2">
						<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.AI_CONTROLS_DATA_OVERRIDE_LABEL}</span>
						<div className="grid gap-1.5">
							{AI_GUARD_KINDS.map((kind) => {
								const override = draft.kindOverrides[kind];
								return (
									<div key={kind} className="flex items-center gap-2">
										<span className="min-w-0 flex-1 truncate text-xs text-stone-600 dark:text-stone-400">{KIND_LABELS[kind]}</span>
										<select
											className={cn(SELECT_CLASSES, "h-7 w-28 text-xs")}
											value={override ?? "inherit"}
											onChange={(e) => setOverride(kind, e.target.value as AiGuardAction | "inherit")}
										>
											<option value="inherit">Default ({ACTION_LABELS[draft.defaultAction]})</option>
											{(["off", "warn", "mask", "block"] as const).map((action) => (
												<option key={action} value={action}>
													{ACTION_LABELS[action]}
												</option>
											))}
										</select>
									</div>
								);
							})}
						</div>
					</div>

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
						{busy ? "Saving…" : m.AI_CONTROLS_DATA_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

// --------------------------------------------------------------- main

export default function DataPolicies() {
	const m = getMessage();
	const [list, reload, update] = useDataPolicies();
	const [dialog, setDialog] = useState<{ policy: DataPolicy | null } | null>(null);
	const [deleting, setDeleting] = useState<DataPolicy | null>(null);
	const [busy, setBusy] = useState(false);

	const save = async (body: string, id: string | null) => {
		const url = id ? `/api/budgets/data-policies/${id}` : "/api/budgets/data-policies";
		const method = id ? "PUT" : "POST";
		const result = await dataPolicyApi<DataPolicy>(url, { method, body });
		update((current) => ({
			...current,
			policies: current.policies.some((p) => p.id === result.id) ? current.policies.map((p) => (p.id === result.id ? result : p)) : [...current.policies, result],
		}));
		toast.success(m.AI_CONTROLS_DATA_SAVED);
		setDialog(null);
	};

	const remove = async () => {
		if (!deleting) return;
		setBusy(true);
		try {
			await dataPolicyApi(`/api/budgets/data-policies/${deleting.id}`, { method: "DELETE" });
			update((current) => ({ ...current, policies: current.policies.filter((p) => p.id !== deleting.id) }));
			toast.success(m.AI_CONTROLS_DATA_DELETED);
			setDeleting(null);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed to delete data policy.");
		} finally {
			setBusy(false);
		}
	};

	const toggle = async (policy: DataPolicy, enabled: boolean) => {
		try {
			const result = await dataPolicyApi<DataPolicy>(`/api/budgets/data-policies/${policy.id}`, {
				method: "PUT",
				body: JSON.stringify({ ...policy, enabled }),
			});
			update((current) => ({
				...current,
				policies: current.policies.map((p) => (p.id === result.id ? result : p)),
			}));
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed to update data policy.");
		}
	};

	if (list.state === "loading") return <Loading />;
	if (list.state === "forbidden") return <Forbidden message={list.message} />;
	if (list.state === "error") return <Failed message={list.message} onRetry={reload} />;

	const { canManage, policies } = list.data;
	const addButton = canManage ? (
		<DemoReadOnly>
			<Button size="sm" onClick={() => setDialog({ policy: null })}>
				<Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
				{m.AI_CONTROLS_DATA_ADD}
			</Button>
		</DemoReadOnly>
	) : null;

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="max-w-2xl space-y-1">
					<h2 className="text-base font-semibold text-stone-900 dark:text-stone-100">{m.AI_CONTROLS_DATA_SUBTITLE.split(":")[0]}</h2>
					<p className="text-sm text-stone-600 dark:text-stone-400">{m.AI_CONTROLS_DATA_SUBTITLE}</p>
				</div>
				{policies.length ? addButton : null}
			</div>

			{!policies.length ? (
				<Empty action={addButton}>{m.AI_CONTROLS_EMPTY_DATA}</Empty>
			) : (
				<ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
					{policies.map((policy) => (
						<PolicyRow
							key={policy.id}
							policy={policy}
							canManage={canManage}
							onEdit={() => setDialog({ policy })}
							onDelete={() => setDeleting(policy)}
							onToggle={(enabled) => toggle(policy, enabled)}
						/>
					))}
				</ul>
			)}

			<PolicyDialog open={!!dialog} editing={dialog?.policy ?? null} onSave={save} onClose={() => setDialog(null)} />

			<AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{m.AI_CONTROLS_DATA_DELETE}</AlertDialogTitle>
						<AlertDialogDescription>{m.AI_CONTROLS_DATA_DELETE_CONFIRM}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{m.CANCEL}</AlertDialogCancel>
						<AlertDialogAction onClick={remove} disabled={busy}>
							{m.AI_CONTROLS_DATA_DELETE}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}
