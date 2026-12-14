"use client";

/**
 * SHIELD: budget enforcement on Costs → Budgets.
 *
 * The enforcement editor in the budget form (warn, throttle or block at
 * percentages, grace margin, overrides, fail mode), the one-line summary on a
 * budget's row, and the override requests panel where approvers decide and
 * requesters follow their requests. Each list has loading, empty, failed and
 * read-only states.
 */

import { useState } from "react";
import { Plus, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Empty, Failed, Field, Loading, SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import { budgetsApi, useBudgetsData } from "@/components/(playground)/costs/budgets";
import getMessage from "@/constants/messages";
import {
	ENFORCEMENT_ACTIONS,
	MAX_ENFORCEMENT_RULES,
	MAX_REQUESTS_PER_MINUTE,
	type BudgetEnforcement,
	type BudgetOverrideView,
	type EnforcementAction,
	type OverrideList,
} from "@/lib/budgets/enforcement/shared";

// ---------------------------------------------------------------- editor

export type RuleDraft = { atPercent: string; action: EnforcementAction; requestsPerMinute: string };
export type EnforcementDraft = { rules: RuleDraft[]; gracePercent: string; overridable: boolean; failClosed: boolean };

export function enforcementDraft(e: BudgetEnforcement | null | undefined): EnforcementDraft {
	return {
		rules: (e?.rules ?? []).map((r) => ({ atPercent: String(r.atPercent), action: r.action, requestsPerMinute: r.requestsPerMinute ? String(r.requestsPerMinute) : "" })),
		gracePercent: String(e?.gracePercent ?? 0),
		overridable: e?.overridable ?? true,
		failClosed: e?.failClosed ?? false,
	};
}

/** The draft as the API takes it, or null when a field is not valid. */
export function enforcementBody(d: EnforcementDraft): BudgetEnforcement | null {
	const rules = [];
	for (const r of d.rules) {
		const at = Number(r.atPercent);
		if (!Number.isInteger(at) || at < 1 || at > 1000) return null;
		if (r.action === "throttle") {
			const rpm = Number(r.requestsPerMinute);
			if (!Number.isInteger(rpm) || rpm < 1 || rpm > MAX_REQUESTS_PER_MINUTE) return null;
			rules.push({ atPercent: at, action: r.action, requestsPerMinute: rpm });
		} else rules.push({ atPercent: at, action: r.action });
	}
	const grace = Number(d.gracePercent || 0);
	if (!Number.isInteger(grace) || grace < 0 || grace > 100) return null;
	return { rules, gracePercent: grace, overridable: d.overridable, failClosed: d.failClosed && rules.some((r) => r.action === "block") };
}

export function EnforcementEditor({ value, onChange }: { value: EnforcementDraft; onChange: (next: EnforcementDraft) => void }) {
	const m = getMessage();
	const setRule = (i: number, patch: Partial<RuleDraft>) => onChange({ ...value, rules: value.rules.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
	const hasBlock = value.rules.some((r) => r.action === "block");
	const invalid = value.rules.length > 0 && enforcementBody(value) === null;
	return (
		<fieldset className="space-y-2 rounded-md border border-stone-200 p-3 text-sm dark:border-stone-800">
			<legend className="px-1 font-medium text-stone-800 dark:text-stone-200">{m.BUDGETS_ENFORCE_TITLE}</legend>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.BUDGETS_ENFORCE_HINT}</p>
			{value.rules.length === 0 ? <p className="text-xs text-stone-600 dark:text-stone-300">{m.BUDGETS_ENFORCE_NONE}</p> : null}
			{value.rules.map((rule, i) => (
				<div key={i} className="grid grid-cols-[5rem_minmax(0,1fr)_6rem_auto] items-end gap-2">
					<Field label={m.BUDGETS_ENFORCE_AT}>
						<Input type="number" min={1} max={1000} value={rule.atPercent} onChange={(e) => setRule(i, { atPercent: e.target.value })} />
					</Field>
					<Field label={m.BUDGETS_ENFORCE_ACTION}>
						<select className={SELECT_CLASSES} value={rule.action} onChange={(e) => setRule(i, { action: e.target.value as EnforcementAction })}>
							{ENFORCEMENT_ACTIONS.map((a) => (
								<option key={a} value={a}>
									{m.BUDGETS_ENFORCE_ACTION_LABELS[a]}
								</option>
							))}
						</select>
					</Field>
					<Field label={m.BUDGETS_ENFORCE_RPM}>
						<Input
							type="number"
							min={1}
							max={MAX_REQUESTS_PER_MINUTE}
							disabled={rule.action !== "throttle"}
							value={rule.action === "throttle" ? rule.requestsPerMinute : ""}
							onChange={(e) => setRule(i, { requestsPerMinute: e.target.value })}
						/>
					</Field>
					<Button type="button" size="sm" variant="ghost" aria-label={m.BUDGETS_ENFORCE_REMOVE} onClick={() => onChange({ ...value, rules: value.rules.filter((_, j) => j !== i) })}>
						<X className="h-3.5 w-3.5" aria-hidden />
					</Button>
				</div>
			))}
			{invalid ? <p className="text-xs text-red-600 dark:text-red-400">{m.BUDGETS_ENFORCE_INVALID}</p> : null}
			<Button
				type="button"
				size="sm"
				variant="outline"
				disabled={value.rules.length >= MAX_ENFORCEMENT_RULES}
				onClick={() => onChange({ ...value, rules: [...value.rules, { atPercent: "100", action: "warn", requestsPerMinute: "" }] })}
			>
				<Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
				{m.BUDGETS_ENFORCE_ADD}
			</Button>
			{value.rules.length ? (
				<>
					<Field label={m.BUDGETS_ENFORCE_GRACE} help={m.BUDGETS_ENFORCE_GRACE_HINT}>
						<Input type="number" min={0} max={100} value={value.gracePercent} onChange={(e) => onChange({ ...value, gracePercent: e.target.value })} />
					</Field>
					<label className="flex items-center gap-2 text-sm text-stone-800 dark:text-stone-200">
						<Switch checked={value.overridable} onCheckedChange={(overridable) => onChange({ ...value, overridable })} aria-label={m.BUDGETS_ENFORCE_OVERRIDABLE} />
						{m.BUDGETS_ENFORCE_OVERRIDABLE}
					</label>
					<label className="flex items-start gap-2 text-sm text-stone-800 dark:text-stone-200">
						<Switch
							checked={value.failClosed && hasBlock}
							disabled={!hasBlock}
							onCheckedChange={(failClosed) => onChange({ ...value, failClosed })}
							aria-label={m.BUDGETS_ENFORCE_FAIL_CLOSED}
						/>
						<span>
							{m.BUDGETS_ENFORCE_FAIL_CLOSED}
							<span className="block text-xs text-stone-500 dark:text-stone-400">{m.BUDGETS_ENFORCE_FAIL_CLOSED_HINT}</span>
						</span>
					</label>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.BUDGETS_ENFORCE_ESTIMATE_HINT}</p>
				</>
			) : null}
		</fieldset>
	);
}

/** "Enforces: Warn at 90%, Block at 100% (grace 5 points)", or null when the budget only alerts. */
export function enforcementSummary(e: BudgetEnforcement | null | undefined): string | null {
	if (!e?.rules.length) return null;
	const m = getMessage();
	const rules = e.rules.map((r) => m.BUDGETS_ENFORCE_RULE(m.BUDGETS_ENFORCE_ACTION_LABELS[r.action], r.atPercent, r.requestsPerMinute)).join(", ");
	return m.BUDGETS_ENFORCE_SUMMARY(rules, e.gracePercent);
}

// --------------------------------------------------------------- overrides

const STATUS_TONE: Record<string, string> = {
	pending: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
	approved: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	denied: "bg-stone-50 text-stone-600 ring-stone-200 dark:bg-stone-900 dark:text-stone-300 dark:ring-stone-700",
	cancelled: "bg-stone-50 text-stone-600 ring-stone-200 dark:bg-stone-900 dark:text-stone-300 dark:ring-stone-700",
};

function OverrideRow({ item, canApprove, onChanged }: { item: BudgetOverrideView; canApprove: boolean; onChanged: (next: BudgetOverrideView) => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const [note, setNote] = useState("");
	const [everyone, setEveryone] = useState(false);
	const decide = async (decision: "approve" | "deny" | "revoke" | "cancel") => {
		setBusy(true);
		try {
			const next = await budgetsApi<BudgetOverrideView>(`/api/budgets/overrides/${item.id}`, {
				method: "PATCH",
				body: JSON.stringify({ decision, note: note.trim() || null, ...(decision === "approve" ? { everyone } : {}) }),
			});
			toast.success(m.BUDGETS_OVERRIDE_DECIDED);
			onChanged(next);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.BUDGETS_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};
	const status = item.status === "approved" && !item.active ? m.BUDGETS_OVERRIDE_EXPIRED : m.BUDGETS_OVERRIDE_STATUS[item.status];
	const mayDecide = canApprove && !item.requestedByMe;
	return (
		<li className="space-y-2 p-4">
			<div className="flex flex-wrap items-center gap-2">
				<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{item.budgetName}</span>
				<span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${STATUS_TONE[item.status]}`}>{status}</span>
				{item.active && item.expiresAt ? (
					<span className="text-xs text-emerald-700 dark:text-emerald-400">{m.BUDGETS_OVERRIDE_ACTIVE_UNTIL(new Date(item.expiresAt).toLocaleString())}</span>
				) : null}
			</div>
			<p className="text-xs text-stone-500 dark:text-stone-400">
				{[
					m.BUDGETS_OVERRIDE_REQUESTED_BY(item.requestedByEmail ?? "—", m.BUDGETS_OVERRIDE_MINUTES(item.requestedMinutes)),
					item.subjectPerson ? m.BUDGETS_OVERRIDE_FOR(item.subjectPerson) : m.BUDGETS_OVERRIDE_FOR_EVERYONE,
					new Date(item.createdAt).toLocaleString(),
				].join(" · ")}
			</p>
			<p className="text-sm text-stone-700 dark:text-stone-300">{item.reason}</p>
			{item.decisionNote ? <p className="text-xs text-stone-500 dark:text-stone-400">{`${item.decidedByEmail ?? ""}: ${item.decisionNote}`}</p> : null}
			{item.status === "pending" && mayDecide ? (
				<div className="space-y-2">
					<Input placeholder={m.BUDGETS_OVERRIDE_NOTE} aria-label={m.BUDGETS_OVERRIDE_NOTE} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
					{item.subjectPerson ? (
						<label className="flex items-center gap-2 text-xs text-stone-700 dark:text-stone-300">
							<input type="checkbox" checked={everyone} onChange={(e) => setEveryone(e.target.checked)} />
							{m.BUDGETS_OVERRIDE_EVERYONE}
						</label>
					) : null}
					<div className="flex gap-2">
						<DemoReadOnly>
							<Button size="sm" onClick={() => decide("approve")} disabled={busy}>
								{m.BUDGETS_OVERRIDE_APPROVE}
							</Button>
						</DemoReadOnly>
						<DemoReadOnly>
							<Button size="sm" variant="outline" onClick={() => decide("deny")} disabled={busy}>
								{m.BUDGETS_OVERRIDE_DENY}
							</Button>
						</DemoReadOnly>
					</div>
				</div>
			) : null}
			{item.active && mayDecide ? (
				<DemoReadOnly>
					<Button size="sm" variant="outline" onClick={() => decide("revoke")} disabled={busy}>
						{m.BUDGETS_OVERRIDE_REVOKE}
					</Button>
				</DemoReadOnly>
			) : null}
			{item.status === "pending" && item.requestedByMe ? (
				<Button size="sm" variant="ghost" onClick={() => decide("cancel")} disabled={busy}>
					{m.BUDGETS_OVERRIDE_CANCEL}
				</Button>
			) : null}
		</li>
	);
}

export function OverridesPanel() {
	const m = getMessage();
	const [load, reload, update] = useBudgetsData<OverrideList>("/api/budgets/overrides");
	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return null;
	if (load.state === "error") return <Failed message={m.BUDGETS_OVERRIDES_FAILED} onRetry={reload} />;
	const { overrides, canApprove } = load.data;
	return (
		<section id="overrides" className="space-y-2">
			<div className="space-y-0.5">
				<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.BUDGETS_OVERRIDES_TITLE}</h3>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.BUDGETS_OVERRIDES_HINT}</p>
			</div>
			{!overrides.length ? (
				<Empty>{m.BUDGETS_OVERRIDES_EMPTY}</Empty>
			) : (
				<ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
					{overrides.map((item) => (
						<OverrideRow
							key={item.id}
							item={item}
							canApprove={canApprove}
							onChanged={(next) => update((current) => ({ ...current, overrides: current.overrides.map((o) => (o.id === next.id ? next : o)) }))}
						/>
					))}
				</ul>
			)}
		</section>
	);
}
