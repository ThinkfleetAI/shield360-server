"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import type { ProtectReadiness } from "@/lib/platform/agent-gateway/protect/readiness";
import type { ActionView } from "@/lib/platform/agent-gateway/protect/ledger";
import type { ActionPolicy } from "@/lib/platform/agent-gateway/protect/policies";
import type { ProtectMode, SensitiveDataSetting } from "@/lib/platform/agent-gateway/protect/mode";
import { Chip, INPUT, MUTED, ROW, SELECT_CLASSES, TABLE, TD, TH, THEAD, callAuthz, when } from "./shared";

// SHIELD: Shield Protect — Security → Agent authorization → Protect. The
// environment's enforcement mode and readiness, what each surface honestly
// covers, the tools the gateway governs and the ones it cannot check, the
// action policies, the approvals waiting, and the action ledger with the
// outcomes a person must settle. "Protected" is never shown because
// telemetry arrives: it is the gateway's enforced mode, and only there.
// Presentation only: every route checks the caller's permission again.

type Policies = ActionPolicy[];

const MODES: ProtectMode[] = ["observe", "warn", "enforced"];

function Readiness({ r, canManage, onChanged }: { r: ProtectReadiness; canManage: boolean; onChanged: () => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const setMode = async (mode: ProtectMode) => {
		if (mode === "enforced" && r.blockers.length && !window.confirm(m.PROTECT_UI_ENFORCE_WITH_BLOCKERS)) return;
		setBusy(true);
		try {
			await callAuthz("/api/agent-access/protect/settings", { method: "PUT", body: JSON.stringify({ mode }) });
			toast.success(m.PROTECT_UI_MODE_SAVED(m.PROTECT_UI_MODE_LABELS[mode]));
			onChanged();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(false);
		}
	};
	// SHIELD: gateway data protection.
	const setSensitive = async (sensitiveData: SensitiveDataSetting) => {
		setBusy(true);
		try {
			await callAuthz("/api/agent-access/protect/settings", { method: "PUT", body: JSON.stringify({ sensitiveData }) });
			toast.success(m.PROTECT_UI_SENSITIVE_SAVED(sensitiveData === "on"));
			onChanged();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(false);
		}
	};
	const sensitive = r.settings.sensitiveData ?? "off";
	const tone = r.settings.mode === "enforced" ? "ok" : r.settings.mode === "warn" ? "warn" : "neutral";
	return (
		<section className="flex flex-col gap-3 rounded-md border border-stone-200 p-3 dark:border-stone-800">
			<div className="flex flex-wrap items-center gap-3">
				<h3 className="text-sm font-medium">{m.PROTECT_UI_MODE_TITLE}</h3>
				<Chip tone={tone}>{m.PROTECT_UI_MODE_LABELS[r.settings.mode]}</Chip>
				{r.settings.unavailable && <Chip tone="bad">{m.PROTECT_UI_MODE_UNAVAILABLE}</Chip>}
				{canManage && (
					<select className={SELECT_CLASSES} value={r.settings.mode} disabled={busy} aria-label={m.PROTECT_UI_MODE_TITLE} onChange={(e) => setMode(e.target.value as ProtectMode)}>
						{MODES.map((mode) => (
							<option key={mode} value={mode}>
								{m.PROTECT_UI_MODE_LABELS[mode]}
							</option>
						))}
					</select>
				)}
			</div>
			<p className={MUTED}>{m.PROTECT_UI_MODE_HELP[r.settings.mode]}</p>
			<div className="flex flex-wrap items-center gap-3 border-t border-stone-200 pt-3 dark:border-stone-800">
				<h3 className="text-sm font-medium">{m.PROTECT_UI_SENSITIVE_TITLE}</h3>
				<Chip tone={sensitive === "on" ? "ok" : "neutral"}>{sensitive === "on" ? m.PROTECT_UI_SENSITIVE_ON : m.PROTECT_UI_SENSITIVE_OFF}</Chip>
				{canManage && (
					<select
						className={SELECT_CLASSES}
						value={sensitive}
						disabled={busy}
						aria-label={m.PROTECT_UI_SENSITIVE_TITLE}
						onChange={(e) => setSensitive(e.target.value as SensitiveDataSetting)}
					>
						<option value="off">{m.PROTECT_UI_SENSITIVE_OFF}</option>
						<option value="on">{m.PROTECT_UI_SENSITIVE_ON}</option>
					</select>
				)}
				<Link href="/compliance/policies?tab=sensitive-data" className="text-xs underline">
					{m.PROTECT_UI_SENSITIVE_POLICY_LINK}
				</Link>
			</div>
			<p className={MUTED}>{m.PROTECT_UI_SENSITIVE_HELP}</p>
			{r.blockers.length > 0 ? (
				<ul className="list-disc pl-5 text-xs text-amber-700 dark:text-amber-300">
					{r.blockers.map((b) => (
						<li key={b}>{m.PROTECT_UI_BLOCKERS[b] ?? b}</li>
					))}
				</ul>
			) : (
				<p className="text-xs text-emerald-700 dark:text-emerald-300">{m.PROTECT_UI_READY}</p>
			)}
			{r.recommendations.length > 0 && (
				<ul className="list-disc pl-5 text-xs text-amber-700 dark:text-amber-300">
					{r.recommendations.map((k) => (
						<li key={k}>{m.PROTECT_UI_RECOMMENDATIONS[k] ?? k}</li>
					))}
				</ul>
			)}
			<div className="flex flex-wrap gap-2 text-xs">
				<Chip tone="neutral">{m.PROTECT_UI_STAT_AGENTS(r.agents.total, r.agents.enrolled)}</Chip>
				<Chip tone={r.agents.killed || r.agents.revoked ? "warn" : "neutral"}>{m.PROTECT_UI_STAT_REVOKED(r.agents.revoked, r.agents.killed)}</Chip>
				<Chip tone="neutral">{m.PROTECT_UI_STAT_TOOLS(r.tools.governed)}</Chip>
				<Chip tone={r.approvals.pending ? "warn" : "neutral"}>{m.PROTECT_UI_STAT_APPROVALS(r.approvals.pending, r.approvals.stale)}</Chip>
				<Chip tone={r.actions.unknown || r.actions.unsettled.length ? "bad" : "neutral"}>{m.PROTECT_UI_STAT_ACTIONS(r.actions.succeeded, r.actions.denied, r.actions.unsettled.length)}</Chip>
			</div>
		</section>
	);
}

function Surfaces({ r }: { r: ProtectReadiness }) {
	const m = getMessage();
	return (
		<section className="flex flex-col gap-2">
			<h3 className="text-sm font-medium">{m.PROTECT_UI_SURFACES_TITLE}</h3>
			<p className={MUTED}>{m.PROTECT_UI_SURFACES_HELP}</p>
			<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
				<table className={TABLE}>
					<thead className={THEAD}>
						<tr>
							<th className={TH}>{m.PROTECT_UI_COL_SURFACE}</th>
							<th className={TH}>{m.PROTECT_UI_COL_LEVEL}</th>
							<th className={TH}>{m.PROTECT_UI_COL_NOTE}</th>
						</tr>
					</thead>
					<tbody>
						{r.surfaces.map((s) => (
							<tr key={s.surface} className={ROW}>
								<td className={TD}>{m.PROTECT_UI_SURFACE_LABELS[s.surface] ?? s.surface}</td>
								<td className={TD}>
									<Chip tone={s.level === "enforced" ? "ok" : s.level === "partially_protected" ? "warn" : "neutral"}>{m.PROTECT_UI_LEVEL_LABELS[s.level]}</Chip>
								</td>
								<td className={`${TD} max-w-xl`}>{s.note}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
			{r.tools.unsupportedSchemas.length > 0 && (
				<div className="rounded-md border border-amber-200 bg-amber-50 p-2 text-xs dark:border-amber-900 dark:bg-amber-950/30">
					<p className="font-medium">{m.PROTECT_UI_UNSUPPORTED_TITLE(r.tools.unsupportedSchemas.length)}</p>
					<ul className="mt-1 list-disc pl-5">
						{r.tools.unsupportedSchemas.map((t) => (
							<li key={`${t.resourceId}.${t.tool}`}>
								<span className="font-mono">
									{t.slug}.{t.tool}
								</span>
								: {t.unsupported.join(", ")} · {m.PROTECT_UI_GRANTED_TO(t.grantedTo)}
							</li>
						))}
					</ul>
				</div>
			)}
		</section>
	);
}

function PolicyForm({ onDone }: { onDone: () => void }) {
	const m = getMessage();
	const [name, setName] = useState("");
	const [patterns, setPatterns] = useState("");
	const [effect, setEffect] = useState<ActionPolicy["effect"]>("deny");
	const [conditions, setConditions] = useState("[]");
	const [limits, setLimits] = useState("[]");
	const [busy, setBusy] = useState(false);
	const save = async () => {
		let parsedConditions: unknown;
		let parsedLimits: unknown;
		try {
			parsedConditions = JSON.parse(conditions || "[]");
			parsedLimits = JSON.parse(limits || "[]");
		} catch {
			toast.error(m.PROTECT_UI_POLICY_JSON_INVALID);
			return;
		}
		setBusy(true);
		try {
			await callAuthz("/api/agent-access/protect/policies", {
				method: "POST",
				body: JSON.stringify({
					name,
					toolPatterns: patterns
						.split(",")
						.map((p) => p.trim())
						.filter(Boolean),
					effect,
					conditions: parsedConditions,
					limits: parsedLimits,
				}),
			});
			toast.success(m.PROTECT_UI_POLICY_SAVED);
			setName("");
			setPatterns("");
			setConditions("[]");
			setLimits("[]");
			onDone();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="grid gap-2 rounded-md border border-stone-200 p-3 text-xs dark:border-stone-800 md:grid-cols-2">
			<label className="flex flex-col gap-1">
				{m.PROTECT_UI_POLICY_NAME}
				<input className={INPUT} value={name} onChange={(e) => setName(e.target.value)} />
			</label>
			<label className="flex flex-col gap-1">
				{m.PROTECT_UI_POLICY_PATTERNS}
				<input className={INPUT} value={patterns} placeholder="payments.send, github.delete_*" onChange={(e) => setPatterns(e.target.value)} />
			</label>
			<label className="flex flex-col gap-1">
				{m.PROTECT_UI_POLICY_EFFECT}
				<select className={SELECT_CLASSES} value={effect} onChange={(e) => setEffect(e.target.value as ActionPolicy["effect"])}>
					{(["allow", "deny", "require_approval"] as const).map((e) => (
						<option key={e} value={e}>
							{m.PROTECT_UI_EFFECT_LABELS[e]}
						</option>
					))}
				</select>
			</label>
			<label className="flex flex-col gap-1 md:col-span-2">
				{m.PROTECT_UI_POLICY_CONDITIONS}
				<textarea className={`${INPUT} h-20 font-mono`} value={conditions} onChange={(e) => setConditions(e.target.value)} />
				<span className={MUTED}>{m.PROTECT_UI_POLICY_CONDITIONS_HELP}</span>
			</label>
			<label className="flex flex-col gap-1 md:col-span-2">
				{m.PROTECT_UI_POLICY_LIMITS}
				<textarea className={`${INPUT} h-16 font-mono`} value={limits} onChange={(e) => setLimits(e.target.value)} />
				<span className={MUTED}>{m.PROTECT_UI_POLICY_LIMITS_HELP}</span>
			</label>
			<div>
				<Button size="sm" disabled={busy || !name || !patterns} onClick={save}>
					{m.PROTECT_UI_POLICY_ADD}
				</Button>
			</div>
		</div>
	);
}

/**
 * The high-risk actions baseline: one action adds the recommended policies.
 * Says plainly that outside enforced mode it only records.
 */
function Baseline({ r, canManage, onChanged }: { r: ProtectReadiness; canManage: boolean; onChanged: () => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const { applied, total } = r.baseline;
	const mode = r.settings.mode;
	const apply = async () => {
		if (mode === "enforced" && !window.confirm(m.PROTECT_UI_BASELINE_CONFIRM_ENFORCED)) return;
		setBusy(true);
		try {
			const result = await callAuthz<{ created: ActionPolicy[] }>("/api/agent-access/protect/baseline", { method: "POST", body: JSON.stringify({}) });
			toast.success(m.PROTECT_UI_BASELINE_APPLIED(result.created.length));
			onChanged();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="flex flex-col gap-2 rounded-md border border-stone-200 p-3 text-xs dark:border-stone-800">
			<div className="flex flex-wrap items-center gap-2">
				<h4 className="text-sm font-medium">{m.PROTECT_UI_BASELINE_TITLE}</h4>
				<Chip tone={applied === total ? "ok" : applied ? "warn" : "neutral"}>{m.PROTECT_UI_BASELINE_STATUS(applied, total)}</Chip>
				<Chip tone={mode === "enforced" ? "ok" : "warn"}>{m.PROTECT_UI_MODE_LABELS[mode]}</Chip>
			</div>
			<p className={MUTED}>{m.PROTECT_UI_BASELINE_HELP}</p>
			<p className={mode === "enforced" ? "text-emerald-700 dark:text-emerald-300" : "text-amber-700 dark:text-amber-300"}>{m.PROTECT_UI_BASELINE_MODE_NOTE[mode]}</p>
			{canManage && applied < total && (
				<div>
					<Button size="sm" disabled={busy} onClick={apply}>
						{applied ? m.PROTECT_UI_BASELINE_APPLY_MISSING : m.PROTECT_UI_BASELINE_APPLY}
					</Button>
				</div>
			)}
		</div>
	);
}

// Inline rather than policies.ts's isCountLimit: that module reaches the database, and this is client code.
const limitText = (l: ActionPolicy["limits"][number], calls: string) => `${l.kind === "count" ? calls : l.path} ≤ ${l.max}/${l.window} (${l.scope})`;

function PoliciesPanel({ policies, readiness, canManage, onChanged }: { policies: Policies; readiness: ProtectReadiness; canManage: boolean; onChanged: () => void }) {
	const m = getMessage();
	const baselineIds = new Set(readiness.baseline.policyIds);
	const remove = async (id: string) => {
		if (!window.confirm(m.PROTECT_UI_POLICY_DELETE_CONFIRM)) return;
		try {
			await callAuthz(`/api/agent-access/protect/policies/${encodeURIComponent(id)}`, { method: "DELETE" });
			onChanged();
		} catch (e) {
			toast.error((e as Error).message);
		}
	};
	return (
		<section className="flex flex-col gap-2">
			<h3 className="text-sm font-medium">{m.PROTECT_UI_POLICIES_TITLE}</h3>
			<p className={MUTED}>{m.PROTECT_UI_POLICIES_HELP}</p>
			<Baseline r={readiness} canManage={canManage} onChanged={onChanged} />
			{!policies.length ? (
				<p className={MUTED}>{m.PROTECT_UI_POLICIES_EMPTY}</p>
			) : (
				<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
					<table className={TABLE}>
						<thead className={THEAD}>
							<tr>
								<th className={TH}>{m.PROTECT_UI_POLICY_NAME}</th>
								<th className={TH}>{m.PROTECT_UI_POLICY_PATTERNS}</th>
								<th className={TH}>{m.PROTECT_UI_POLICY_EFFECT}</th>
								<th className={TH}>{m.PROTECT_UI_POLICY_CONDITIONS}</th>
								<th className={TH}>{m.PROTECT_UI_POLICY_LIMITS}</th>
								<th className={TH}></th>
							</tr>
						</thead>
						<tbody>
							{policies.map((p) => (
								<tr key={p.id} className={ROW}>
									<td className={TD}>
										{p.name}
										{baselineIds.has(p.id) && <Chip tone="neutral">{m.PROTECT_UI_BASELINE_CHIP}</Chip>}
										{!p.enabled && <Chip tone="neutral">{m.PROTECT_UI_POLICY_DISABLED}</Chip>}
									</td>
									<td className={`${TD} font-mono`}>{p.toolPatterns.join(", ")}</td>
									<td className={TD}>
										<Chip tone={p.effect === "allow" ? "ok" : p.effect === "deny" ? "bad" : "warn"}>{m.PROTECT_UI_EFFECT_LABELS[p.effect]}</Chip>
									</td>
									<td className={`${TD} font-mono`}>{p.conditions.map((c) => `${c.path} ${c.op} ${c.value === undefined ? "" : JSON.stringify(c.value)}`).join("; ") || "—"}</td>
									<td className={`${TD} font-mono`}>{p.limits.map((l) => limitText(l, m.PROTECT_UI_LIMIT_CALLS)).join("; ") || "—"}</td>
									<td className={TD}>
										{canManage && (
											<Button size="sm" variant="ghost" className="h-6 px-1 text-xs" onClick={() => remove(p.id)}>
												{m.PROTECT_UI_POLICY_DELETE}
											</Button>
										)}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
			{canManage && <PolicyForm onDone={onChanged} />}
		</section>
	);
}

function Reconcile({ action, onDone }: { action: ActionView; onDone: () => void }) {
	const m = getMessage();
	const [outcome, setOutcome] = useState<"succeeded" | "failed" | "not_executed">("not_executed");
	const [note, setNote] = useState("");
	const [busy, setBusy] = useState(false);
	const settle = async () => {
		setBusy(true);
		try {
			await callAuthz(`/api/agent-access/protect/actions/${encodeURIComponent(action.id)}/reconcile`, { method: "POST", body: JSON.stringify({ outcome, note }) });
			toast.success(m.PROTECT_UI_RECONCILED);
			onDone();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="flex flex-wrap items-center gap-1">
			<select className={SELECT_CLASSES} value={outcome} onChange={(e) => setOutcome(e.target.value as typeof outcome)} aria-label={m.PROTECT_UI_RECONCILE}>
				{(["succeeded", "failed", "not_executed"] as const).map((o) => (
					<option key={o} value={o}>
						{m.PROTECT_UI_RECONCILE_LABELS[o]}
					</option>
				))}
			</select>
			<input className={`${INPUT} h-7 w-40`} placeholder={m.PROTECT_UI_RECONCILE_NOTE} value={note} onChange={(e) => setNote(e.target.value)} />
			<Button size="sm" variant="outline" className="h-7 text-xs" disabled={busy} onClick={settle}>
				{m.PROTECT_UI_RECONCILE}
			</Button>
		</div>
	);
}

function Ledger({ actions, canManage, onChanged }: { actions: ActionView[]; canManage: boolean; onChanged: () => void }) {
	const m = getMessage();
	if (!actions.length) return <p className={MUTED}>{m.PROTECT_UI_LEDGER_EMPTY}</p>;
	const tone = (s: ActionView["status"]) => (s === "succeeded" ? "ok" : s === "denied" || s === "failed" ? "bad" : s === "unknown" ? "bad" : "warn");
	return (
		<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
			<table className={TABLE}>
				<thead className={THEAD}>
					<tr>
						<th className={TH}>{m.PROTECT_UI_COL_WHEN}</th>
						<th className={TH}>{m.AGENT_AUTHZ_COL_AGENT}</th>
						<th className={TH}>{m.PROTECT_UI_COL_TOOL}</th>
						<th className={TH}>{m.PROTECT_UI_COL_STATUS}</th>
						<th className={TH}>{m.PROTECT_UI_COL_REASONS}</th>
						<th className={TH}>{m.PROTECT_UI_COL_MODE}</th>
						<th className={TH}></th>
					</tr>
				</thead>
				<tbody>
					{actions.map((a) => (
						<tr key={a.id} className={ROW}>
							<td className={TD}>{when(a.createdAt)}</td>
							<td className={TD}>{a.agentName || a.agentId}</td>
							<td className={`${TD} font-mono`}>
								{a.tool}
								{a.action && <span className={MUTED}> · {a.action}</span>}
							</td>
							<td className={TD}>
								<Chip tone={tone(a.status)}>{m.PROTECT_UI_STATUS_LABELS[a.status] ?? a.status}</Chip>
								{!a.enforced && <Chip tone="warn">{m.PROTECT_UI_OBSERVED}</Chip>}
							</td>
							<td className={`${TD} max-w-xs font-mono`}>
								{a.reasonCodes.join(", ") || "—"}
								{a.errorSummary && <div className={MUTED}>{a.errorSummary}</div>}
								{a.reconciledAt && <div className={MUTED}>{m.PROTECT_UI_RECONCILED_BY(when(a.reconciledAt), a.reconcileNote)}</div>}
							</td>
							<td className={TD}>{m.PROTECT_UI_MODE_LABELS[a.mode] ?? a.mode}</td>
							<td className={TD}>{canManage && (a.status === "unknown" || a.status === "executing") && !a.reconciledAt && <Reconcile action={a} onDone={onChanged} />}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

export default function Protect({ canManage }: { canManage: boolean }) {
	const m = getMessage();
	const [readiness, setReadiness] = useState<ProtectReadiness | null>(null);
	const [policies, setPolicies] = useState<Policies>([]);
	const [actions, setActions] = useState<ActionView[]>([]);
	const [status, setStatus] = useState<string>("");
	const [failed, setFailed] = useState<string | null>(null);

	const load = useCallback(async () => {
		setFailed(null);
		try {
			const [r, p, a] = await Promise.all([
				callAuthz<ProtectReadiness>("/api/agent-access/protect/readiness"),
				callAuthz<Policies>("/api/agent-access/protect/policies"),
				callAuthz<ActionView[]>(`/api/agent-access/protect/actions${status ? `?status=${status}` : ""}`),
			]);
			setReadiness(r);
			setPolicies(p);
			setActions(a);
		} catch (e) {
			setFailed((e as Error).message || m.AGENT_AUTHZ_LOAD_FAILED);
		}
	}, [status, m.AGENT_AUTHZ_LOAD_FAILED]);

	useEffect(() => {
		load();
	}, [load]);

	if (failed) {
		return (
			<div className="flex items-center gap-3 rounded-md border border-red-200 p-4 text-sm text-red-700 dark:border-red-900 dark:text-red-300" role="alert">
				{failed}
				<Button size="sm" variant="outline" onClick={load}>
					{m.AGENT_AUTHZ_RETRY}
				</Button>
			</div>
		);
	}
	if (!readiness) return <p className={MUTED}>{m.AGENT_AUTHZ_LOADING}</p>;

	return (
		<div className="flex flex-col gap-5">
			<Readiness r={readiness} canManage={canManage} onChanged={load} />
			<Surfaces r={readiness} />
			<PoliciesPanel policies={policies} readiness={readiness} canManage={canManage} onChanged={load} />
			<section className="flex flex-col gap-2">
				<div className="flex flex-wrap items-center gap-2">
					<h3 className="text-sm font-medium">{m.PROTECT_UI_LEDGER_TITLE}</h3>
					<select className={SELECT_CLASSES} value={status} aria-label={m.PROTECT_UI_COL_STATUS} onChange={(e) => setStatus(e.target.value)}>
						<option value="">{m.PROTECT_UI_STATUS_ALL}</option>
						{(["denied", "awaiting_approval", "executing", "succeeded", "failed", "unknown"] as const).map((s) => (
							<option key={s} value={s}>
								{m.PROTECT_UI_STATUS_LABELS[s]}
							</option>
						))}
					</select>
				</div>
				<p className={MUTED}>{m.PROTECT_UI_LEDGER_HELP}</p>
				<Ledger actions={actions} canManage={canManage} onChanged={load} />
			</section>
		</div>
	);
}
