"use client";

// SHIELD: managed tiers — Alerts → Provider findings: the actions the
// monitoring provider asked for or took under a playbook. The organisation
// approves (which runs it, as the approver), declines or undoes; the
// provider's staff see the same list read-only, propose an action about a
// finding (ProposeActionForm) and run a pre-approved playbook. The server
// decides who may do which; this only offers what the routes would accept.

import { useCallback, useEffect, useState } from "react";
import { Loader2, Zap } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";

export type ActionKind = "block_address" | "virtual_patch" | "route_waf_block" | "revoke_device";

export type ManagedAction = {
	id: string;
	databaseConfigId: string;
	findingId: string | null;
	source: "request" | "playbook";
	playbookName: string | null;
	kind: ActionKind;
	what: string;
	reason: string;
	impact: string | null;
	impactDefault: string;
	undoHow: string;
	durationMinutes: number | null;
	status: string;
	providerName: string;
	requestedByName: string;
	decisionNote: string | null;
	executedAt: string | null;
	revertAt: string | null;
	failureReason: string | null;
	expiresAt: string;
	createdAt: string;
	canUndo: boolean;
};

type View = { actions: ManagedAction[]; kinds: ActionKind[]; tier: string | null; canPropose: boolean; canTrigger: boolean; canApprove: boolean };

type Playbook = { id: string; name: string; template: "block_address" | "virtual_patch_kev" | "route_waf_block"; status: "active" | "revoked"; routes: string[]; apps: string[]; layer: string | null; maxDurationMinutes: number | null };

const when = (value: string) => formatDateTime(value, { dateStyle: "medium", timeStyle: "short" });

const STATUS_TONE: Record<string, string> = {
	pending: "border-amber-300 text-amber-700 dark:border-amber-900 dark:text-amber-300",
	executed: "border-emerald-300 text-emerald-700 dark:border-emerald-900 dark:text-emerald-300",
	failed: "border-red-300 text-red-700 dark:border-red-900 dark:text-red-300",
};

export async function postJson(url: string, body?: unknown): Promise<{ ok: boolean; err?: string; data?: unknown }> {
	try {
		const response = await fetch(url, {
			method: "POST",
			headers: { ...getRequestHeaders({}), "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const parsed = (await response.json().catch(() => null)) as { err?: string; data?: unknown } | null;
		return { ok: response.ok, err: parsed?.err, data: parsed?.data };
	} catch {
		return { ok: false };
	}
}

/** The fields one kind of action needs, as the request's params. Null while incomplete. */
export function paramsFor(kind: ActionKind, f: { address: string; advisory: string; asset: string; layer: string; route: string; kid: string }): Record<string, string> | null {
	if (kind === "block_address") return f.address.trim() ? { address: f.address.trim() } : null;
	if (kind === "virtual_patch") return f.advisory.trim() && f.asset.trim() ? { advisory: f.advisory.trim(), asset: f.asset.trim(), layer: f.layer || "edge" } : null;
	if (kind === "route_waf_block") return f.route.trim() ? { route: f.route.trim() } : null;
	return f.kid.trim() ? { kid: f.kid.trim() } : null;
}

function ParamFields({ kind, fields, set, idPrefix }: { kind: ActionKind; fields: Record<string, string>; set: (key: string, value: string) => void; idPrefix: string }) {
	const m = getMessage();
	const field = (key: string, label: string) => (
		<div className="flex flex-col gap-1">
			<Label htmlFor={`${idPrefix}-${key}`} className="text-xs">{label}</Label>
			<Input id={`${idPrefix}-${key}`} value={fields[key] ?? ""} onChange={(e) => set(key, e.target.value)} className="h-8 w-[220px] text-xs" />
		</div>
	);
	if (kind === "block_address") return field("address", m.MANAGED_ACTION_FIELD_ADDRESS);
	if (kind === "route_waf_block") return field("route", m.MANAGED_ACTION_FIELD_ROUTE);
	if (kind === "revoke_device") return field("kid", m.MANAGED_ACTION_FIELD_DEVICE);
	return (
		<>
			{field("advisory", m.MANAGED_ACTION_FIELD_ADVISORY)}
			{field("asset", m.MANAGED_ACTION_FIELD_APP)}
			<div className="flex flex-col gap-1">
				<Label className="text-xs">{m.MANAGED_ACTION_FIELD_LAYER}</Label>
				<Select value={fields.layer || "edge"} onValueChange={(v) => set("layer", v)}>
					<SelectTrigger className="h-8 w-[120px] text-xs" aria-label={m.MANAGED_ACTION_FIELD_LAYER}>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{(["edge", "sdk"] as const).map((l) => (
							<SelectItem key={l} value={l} className="text-xs">
								{m.MANAGED_ACTION_LAYER_LABEL[l]}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>
		</>
	);
}

/** A provider proposes an action about one finding. */
export function ProposeActionForm({ findingId, kinds, onSent }: { findingId: string; kinds: ActionKind[]; onSent: () => void | Promise<void> }) {
	const m = getMessage();
	const [kind, setKind] = useState<ActionKind>(kinds[0] ?? "block_address");
	const [fields, setFields] = useState<Record<string, string>>({ layer: "edge" });
	const [reason, setReason] = useState("");
	const [impact, setImpact] = useState("");
	const [hours, setHours] = useState("");
	const [saving, setSaving] = useState(false);
	const params = paramsFor(kind, { address: "", advisory: "", asset: "", layer: "edge", route: "", kid: "", ...fields });
	const duration = hours.trim() ? Math.round(Number(hours) * 60) : null;
	const canSend = !!params && !!reason.trim() && !saving && (duration === null || (Number.isFinite(duration) && duration >= 5));

	const send = async () => {
		setSaving(true);
		const result = await postJson("/api/managed/actions", { findingId, kind, params, reason, impact: impact || undefined, ...(duration ? { durationMinutes: duration } : {}) });
		setSaving(false);
		if (!result.ok) {
			toast.error(result.err || m.MANAGED_ACTION_FAILED, { id: "managed-action" });
			return;
		}
		toast.success(m.MANAGED_ACTION_SENT, { id: "managed-action" });
		setReason("");
		setImpact("");
		setHours("");
		await onSent();
	};

	return (
		<div className="flex flex-col gap-2 border-t border-stone-200 pt-2 dark:border-stone-800" data-testid="managed-action-propose">
			<p className="text-xs font-medium text-stone-900 dark:text-stone-100">{m.MANAGED_ACTION_PROPOSE_TITLE}</p>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_ACTION_PROPOSE_NOTE}</p>
			<div className="flex flex-wrap items-end gap-2">
				<div className="flex flex-col gap-1">
					<Label className="text-xs">{m.MANAGED_ACTION_FIELD_KIND}</Label>
					<Select value={kind} onValueChange={(v) => setKind(v as ActionKind)}>
						<SelectTrigger className="h-8 w-[260px] text-xs" aria-label={m.MANAGED_ACTION_FIELD_KIND}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{kinds.map((k) => (
								<SelectItem key={k} value={k} className="text-xs">
									{m.MANAGED_ACTION_KIND_LABEL[k]}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
				<ParamFields kind={kind} fields={fields} set={(k, v) => setFields((f) => ({ ...f, [k]: v }))} idPrefix={`propose-${findingId}`} />
				{kind !== "revoke_device" ? (
					<div className="flex flex-col gap-1">
						<Label htmlFor={`propose-${findingId}-hours`} className="text-xs">{m.MANAGED_ACTION_FIELD_DURATION}</Label>
						<Input id={`propose-${findingId}-hours`} type="number" min={1} max={168} value={hours} onChange={(e) => setHours(e.target.value)} className="h-8 w-[120px] text-xs" />
					</div>
				) : null}
			</div>
			<div className="flex flex-col gap-1">
				<Label htmlFor={`propose-${findingId}-reason`} className="text-xs">{m.MANAGED_ACTION_FIELD_REASON}</Label>
				<Textarea id={`propose-${findingId}-reason`} value={reason} maxLength={2000} onChange={(e) => setReason(e.target.value)} className="min-h-[56px] text-xs" />
			</div>
			<div className="flex flex-col gap-1">
				<Label htmlFor={`propose-${findingId}-impact`} className="text-xs">{m.MANAGED_ACTION_FIELD_IMPACT}</Label>
				<Textarea id={`propose-${findingId}-impact`} value={impact} maxLength={2000} onChange={(e) => setImpact(e.target.value)} className="min-h-[40px] text-xs" />
			</div>
			<div>
				<Button size="sm" className="h-8" onClick={send} disabled={!canSend}>
					{saving ? m.MANAGED_ACTION_SENDING : m.MANAGED_ACTION_SEND}
				</Button>
			</div>
		</div>
	);
}

function PlaybookTrigger({ onRan }: { onRan: () => Promise<void> }) {
	const m = getMessage();
	const [playbooks, setPlaybooks] = useState<Playbook[]>([]);
	const [chosen, setChosen] = useState("");
	const [fields, setFields] = useState<Record<string, string>>({ layer: "edge" });
	const [reason, setReason] = useState("");
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		void (async () => {
			try {
				const response = await fetch("/api/managed/playbooks", { headers: getRequestHeaders({}) });
				const body = (await response.json().catch(() => null)) as { data?: { playbooks: Playbook[] } } | null;
				const active = (body?.data?.playbooks ?? []).filter((p) => p.status === "active");
				setPlaybooks(active);
				setChosen((c) => c || active[0]?.id || "");
			} catch {
				setPlaybooks([]);
			}
		})();
	}, []);

	const playbook = playbooks.find((p) => p.id === chosen);
	if (!playbooks.length) return null;
	const kind: ActionKind = playbook?.template === "virtual_patch_kev" ? "virtual_patch" : playbook?.template === "route_waf_block" ? "route_waf_block" : "block_address";
	const params = paramsFor(kind, { address: "", advisory: "", asset: "", route: "", kid: "", ...fields, layer: playbook?.layer || fields.layer || "edge" });

	const run = async () => {
		if (!playbook) return;
		setSaving(true);
		const result = await postJson(`/api/managed/playbooks/${playbook.id}/trigger`, { params, reason });
		setSaving(false);
		const status = (result.data as { status?: string } | undefined)?.status;
		if (!result.ok || status !== "executed") {
			toast.error(result.err || m.MANAGED_PLAYBOOK_TRIGGER_FAILED, { id: "managed-playbook" });
			if (result.ok) await onRan();
			return;
		}
		toast.success(m.MANAGED_PLAYBOOK_TRIGGERED, { id: "managed-playbook" });
		setReason("");
		await onRan();
	};

	return (
		<section className="flex flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800" data-testid="managed-playbook-trigger">
			<h4 className="text-xs font-semibold text-stone-900 dark:text-stone-100">{m.MANAGED_PLAYBOOK_TRIGGER_TITLE}</h4>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_PLAYBOOK_TRIGGER_NOTE}</p>
			<div className="flex flex-wrap items-end gap-2">
				<div className="flex flex-col gap-1">
					<Label className="text-xs">{m.MANAGED_PLAYBOOK_FIELD_TEMPLATE}</Label>
					<Select value={chosen} onValueChange={setChosen}>
						<SelectTrigger className="h-8 w-[280px] text-xs" aria-label={m.MANAGED_PLAYBOOK_FIELD_TEMPLATE}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{playbooks.map((p) => (
								<SelectItem key={p.id} value={p.id} className="text-xs">
									{p.name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
				{kind === "virtual_patch" ? (
					<ParamFields kind={kind} fields={{ ...fields, layer: playbook?.layer || "edge" }} set={(k, v) => setFields((f) => ({ ...f, [k]: v }))} idPrefix="trigger" />
				) : (
					<ParamFields kind={kind} fields={fields} set={(k, v) => setFields((f) => ({ ...f, [k]: v }))} idPrefix="trigger" />
				)}
			</div>
			<div className="flex flex-col gap-1">
				<Label htmlFor="trigger-reason" className="text-xs">{m.MANAGED_ACTION_FIELD_REASON}</Label>
				<Textarea id="trigger-reason" value={reason} maxLength={2000} onChange={(e) => setReason(e.target.value)} className="min-h-[48px] text-xs" />
			</div>
			<div>
				<Button size="sm" className="h-8" onClick={run} disabled={!playbook || !params || !reason.trim() || saving}>
					{m.MANAGED_PLAYBOOK_TRIGGER}
				</Button>
			</div>
		</section>
	);
}

function ActionCard({ action, view, highlighted, onChanged }: { action: ManagedAction; view: View; highlighted: boolean; onChanged: () => Promise<void> }) {
	const m = getMessage();
	const [note, setNote] = useState("");
	const [busy, setBusy] = useState(false);

	const act = async (verb: "approve" | "decline" | "undo") => {
		if (verb === "undo" && !window.confirm(m.MANAGED_ACTION_UNDO_CONFIRM)) return;
		setBusy(true);
		const result = await postJson(`/api/managed/actions/${action.id}/${verb}`, verb === "undo" ? undefined : { note: note.trim() || undefined });
		setBusy(false);
		if (!result.ok) {
			toast.error(result.err || m.MANAGED_ACTION_FAILED, { id: "managed-action" });
			await onChanged();
			return;
		}
		const status = (result.data as { status?: string } | undefined)?.status;
		if (verb === "approve") {
			if (status === "executed") toast.success(m.MANAGED_ACTION_APPROVED, { id: "managed-action" });
			else toast.error(m.MANAGED_ACTION_APPROVED_FAILED, { id: "managed-action" });
		} else toast.success(verb === "decline" ? m.MANAGED_ACTION_DECLINED : m.MANAGED_ACTION_UNDONE, { id: "managed-action" });
		setNote("");
		await onChanged();
	};

	const pending = action.status === "pending";
	return (
		<li
			className={`flex flex-col gap-2 rounded-md border p-3 ${highlighted ? "border-sky-400 dark:border-sky-700" : "border-stone-200 dark:border-stone-800"}`}
			data-testid="managed-action"
		>
			<div className="flex flex-wrap items-center gap-2">
				<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{action.what}</span>
				{action.source === "playbook" && action.playbookName ? (
					<Badge variant="outline" className="h-5 px-2 text-[11px]">
						{m.MANAGED_ACTION_SOURCE_PLAYBOOK(action.playbookName)}
					</Badge>
				) : null}
				<Badge variant="outline" className={`ml-auto h-5 px-2 text-[11px] ${STATUS_TONE[action.status] ?? ""}`}>
					{m.MANAGED_ACTION_STATUS_LABEL[action.status] ?? action.status}
				</Badge>
			</div>
			<p className="text-xs text-stone-500 dark:text-stone-400">
				{m.MANAGED_ACTION_BYLINE(action.requestedByName, action.providerName, when(action.createdAt))}
				{pending ? ` · ${m.MANAGED_ACTION_EXPIRES(when(action.expiresAt))}` : ""}
				{action.durationMinutes ? ` · ${m.MANAGED_ACTION_FOR(m.MANAGED_DURATION(action.durationMinutes))}` : ""}
				{action.revertAt && action.status === "executed" ? ` · ${m.MANAGED_ACTION_REVERTS(when(action.revertAt))}` : ""}
			</p>
			<dl className="grid gap-1 text-xs sm:grid-cols-[120px_1fr]">
				<dt className="font-medium text-stone-900 dark:text-stone-100">{m.MANAGED_ACTION_WHY}</dt>
				<dd className="whitespace-pre-wrap text-stone-700 dark:text-stone-300">{action.reason}</dd>
				<dt className="font-medium text-stone-900 dark:text-stone-100">{m.MANAGED_ACTION_IMPACT_LABEL}</dt>
				<dd className="whitespace-pre-wrap text-stone-700 dark:text-stone-300">{[action.impact, action.impactDefault].filter(Boolean).join("\n")}</dd>
				<dt className="font-medium text-stone-900 dark:text-stone-100">{m.MANAGED_ACTION_UNDO_LABEL}</dt>
				<dd className="text-stone-700 dark:text-stone-300">{action.undoHow}</dd>
			</dl>
			{action.failureReason ? <p className="text-xs text-red-700 dark:text-red-300">{m.MANAGED_ACTION_FAILURE(action.failureReason)}</p> : null}
			{action.decisionNote ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_FINDING_NOTE_SHOWN(action.decisionNote)}</p> : null}
			{view.canApprove && pending ? (
				<div className="flex flex-wrap items-end gap-2">
					<Input
						value={note}
						maxLength={1000}
						placeholder={m.MANAGED_ACTION_NOTE_PLACEHOLDER}
						aria-label={m.MANAGED_ACTION_NOTE_PLACEHOLDER}
						onChange={(e) => setNote(e.target.value)}
						className="h-8 min-w-[220px] flex-1 text-xs"
					/>
					<Button size="sm" className="h-8 text-xs" disabled={busy} onClick={() => void act("approve")}>
						{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : m.MANAGED_ACTION_APPROVE}
					</Button>
					<Button size="sm" variant="outline" className="h-8 text-xs" disabled={busy} onClick={() => void act("decline")}>
						{m.MANAGED_ACTION_DECLINE}
					</Button>
				</div>
			) : null}
			{view.canApprove && action.canUndo ? (
				<div>
					<Button size="sm" variant="outline" className="h-8 text-xs" disabled={busy} onClick={() => void act("undo")}>
						{m.MANAGED_ACTION_UNDO}
					</Button>
				</div>
			) : null}
		</li>
	);
}

export default function ManagedActions({ highlighted, refreshKey = 0 }: { highlighted?: string | null; refreshKey?: number }) {
	const m = getMessage();
	const [view, setView] = useState<View | null>(null);
	const [state, setState] = useState<"loading" | "ready" | "failed">("loading");

	const load = useCallback(async () => {
		setState("loading");
		try {
			const response = await fetch("/api/managed/actions", { headers: getRequestHeaders({}) });
			const body = (await response.json().catch(() => null)) as { data?: View } | null;
			if (!response.ok || !body?.data) throw new Error(String(response.status));
			setView(body.data);
			setState("ready");
		} catch {
			setState("failed");
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load, refreshKey]);

	const pending = view?.actions.filter((a) => a.status === "pending").length ?? 0;
	const provider = !!view && (view.canPropose || view.canTrigger);

	return (
		<section className="flex flex-col gap-3" data-testid="managed-actions">
			<div className="flex flex-wrap items-center gap-2">
				<h3 className="flex items-center gap-1.5 text-sm font-semibold text-stone-900 dark:text-stone-100">
					<Zap className="h-4 w-4" />
					{m.MANAGED_ACTIONS_TITLE}
				</h3>
				{pending ? (
					<Badge variant="outline" className={`h-5 px-2 text-[11px] ${STATUS_TONE.pending}`}>
						{m.MANAGED_ACTIONS_PENDING(pending)}
					</Badge>
				) : null}
			</div>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_ACTIONS_DESCRIPTION}</p>
			{view?.canTrigger ? <PlaybookTrigger onRan={load} /> : null}
			{state === "loading" && !view ? (
				<div className="flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
					<Loader2 className="h-3.5 w-3.5 animate-spin" />
					{m.MANAGED_ACTIONS_LOADING}
				</div>
			) : state === "failed" && !view ? (
				<div className="flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
					<span>{m.MANAGED_ACTIONS_LOAD_FAILED}</span>
					<Button size="sm" variant="outline" className="h-7" onClick={() => void load()}>
						{m.CONTROLS_RETRY}
					</Button>
				</div>
			) : view && view.actions.length ? (
				<>
					{!view.canApprove ? (
						<p className="text-xs text-stone-500 dark:text-stone-400" data-testid="managed-actions-read-only">
							{provider ? m.MANAGED_ACTIONS_PROVIDER_READ_ONLY : m.MANAGED_ACTIONS_READ_ONLY}
						</p>
					) : null}
					<ul className="flex flex-col gap-3">
						{view.actions.map((a) => (
							<ActionCard key={a.id} action={a} view={view} highlighted={highlighted === a.id} onChanged={load} />
						))}
					</ul>
				</>
			) : view ? (
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_ACTIONS_NONE}</p>
			) : null}
		</section>
	);
}
