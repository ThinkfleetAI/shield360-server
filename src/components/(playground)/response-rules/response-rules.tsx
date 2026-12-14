"use client";

// SHIELD: response rules — Security → WAF → Response rules. The routes
// (app/api/response-rules) authorize and validate; this page only shows and
// edits. Everything it shows about a fired rule is on this page (the side
// panel): it links to no other workspace.

import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Plus, ShieldCheck, Sparkles, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
// SHIELD: security drill-down — an action opens its client's actor view and Edge events.
import Link from "next/link";
import { responseTargetActorHref, wafClientHref } from "@/lib/security/drill/record-links";
import { windowCovering } from "@/lib/security/runtime-events/shared";
// SHIELD: one rules engine — response rules are threshold rules of the rule set.
import { saveThresholdChange, type ThresholdChange } from "@/components/(playground)/security/rules/threshold-save";
// SHIELD: Protection settings sub-tabs — the section's save bar and leave prompt.
import { useUnsavedForm } from "@/components/(playground)/security/rules/unsaved-changes";
import { responseRuleHref } from "@/lib/security/rules/view";
import {
	AI_ACTIONS,
	parseAllowValue,
	parseRuleBody,
	RESPONSE_DEFAULTS,
	RESPONSE_LIMITS,
	RESPONSE_MODES,
	RESPONSE_TRIGGERS,
	TRIGGER_DEFAULTS,
	TRIGGER_FILTERS,
	TRIGGER_GROUPS,
	ttlRemainingSeconds,
	type AiAction,
	type ResponseActionView,
	type ResponseOverview,
	type ResponseRuleInput,
	type ResponseRuleView,
	type ResponseSettingsView,
	type ResponseTrigger,
} from "@/lib/platform/response-rules/shared";

const SELECT = "flex h-9 w-full rounded-md border border-stone-200 bg-transparent px-3 text-sm dark:border-stone-800";
const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const TH = "px-3 py-2 text-left text-xs font-medium text-stone-500 dark:text-stone-400";
const TD = "px-3 py-2 align-top text-sm text-stone-700 dark:text-stone-300";

const OUTCOME_TONE: Record<ResponseActionView["outcome"], string> = {
	monitored: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
	alerted: "bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
	challenged: "bg-sky-50 text-sky-700 dark:bg-sky-950 dark:text-sky-300",
	blocked: "bg-rose-50 text-rose-700 dark:bg-rose-950 dark:text-rose-300",
	pending_approval: "bg-violet-50 text-violet-700 dark:bg-violet-950 dark:text-violet-300",
	rejected: "bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-400",
	undone: "bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-400",
	expired: "bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-400",
	skipped: "bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-400",
};

function newRule(trigger: ResponseTrigger = "path_scan"): ResponseRuleInput {
	const d = TRIGGER_DEFAULTS[trigger];
	return {
		name: getMessage().RESPONSE_TRIGGER_LABELS[trigger],
		enabled: true,
		mode: RESPONSE_DEFAULTS.mode,
		trigger,
		groupBy: d.groupBy,
		threshold: d.threshold,
		windowSeconds: RESPONSE_DEFAULTS.windowSeconds,
		action: d.action,
		blockTtlMinutes: RESPONSE_DEFAULTS.blockTtlMinutes,
		cooldownMinutes: RESPONSE_DEFAULTS.cooldownMinutes,
		requireApproval: false,
		filter: [],
	};
}

/** SHIELD: RASP triggers — a filter value in words. */
const filterLabel = (trigger: ResponseTrigger, v: string) => (trigger === "waf_matches" ? getMessage().RESPONSE_WAF_CATEGORY_LABELS[v] : getMessage().RESPONSE_RASP_TYPE_LABELS[v]) ?? v;

function useSend(onDone: () => void) {
	const { fireRequest, isLoading } = useFetchWrapper<unknown>();
	const send = useCallback(
		(requestType: "POST" | "PUT" | "DELETE", url: string, body: unknown, success: string, after?: () => void) =>
			fireRequest({
				requestType,
				url,
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
				successCb: () => {
					toast.success(success);
					after?.();
					onDone();
				},
				failureCb: (err?: string) => toast.error(err || getMessage().OPERATION_FAILED),
			}),
		[fireRequest, onDone]
	);
	return { send, busy: isLoading };
}

function RuleForm({ initial, onCancel, onSave, busy }: { initial: ResponseRuleInput; onCancel: () => void; onSave: (rule: ResponseRuleInput) => void; busy: boolean }) {
	const m = getMessage();
	const [rule, setRule] = useState<ResponseRuleInput>(initial);
	const set = <K extends keyof ResponseRuleInput>(key: K, value: ResponseRuleInput[K]) => setRule((r) => ({ ...r, [key]: value }));
	const groups = TRIGGER_GROUPS[rule.trigger];
	const addressOnly = rule.groupBy !== "client_ip";
	const changeTrigger = (trigger: ResponseTrigger) => {
		const d = TRIGGER_DEFAULTS[trigger];
		setRule((r) => ({ ...r, trigger, groupBy: d.groupBy, threshold: d.threshold, action: d.action, filter: [] }));
	};
	const submit = () => {
		const parsed = parseRuleBody(rule);
		if (!parsed.ok) {
			toast.error(m.RESPONSE_INVALID_FIELD(parsed.field));
			return;
		}
		onSave(parsed.rule);
	};
	const number = (key: "threshold" | "windowSeconds" | "blockTtlMinutes" | "cooldownMinutes") => (
		<Input id={`rr-${key}`} type="number" min={0} value={Number.isFinite(rule[key]) ? rule[key] : ""} onChange={(e) => set(key, Number(e.target.value))} />
	);
	return (
		<div className="grid gap-3 rounded-md bg-stone-50 p-3 dark:bg-stone-900 md:grid-cols-3">
			<div className="md:col-span-3">
				<Label htmlFor="rr-name">{m.RESPONSE_FIELD_NAME}</Label>
				<Input id="rr-name" value={rule.name} maxLength={RESPONSE_LIMITS.name} onChange={(e) => set("name", e.target.value)} />
			</div>
			<div>
				<Label htmlFor="rr-trigger">{m.RESPONSE_FIELD_TRIGGER}</Label>
				<select id="rr-trigger" className={SELECT} value={rule.trigger} onChange={(e) => changeTrigger(e.target.value as ResponseTrigger)}>
					{RESPONSE_TRIGGERS.map((t) => (
						<option key={t} value={t}>
							{m.RESPONSE_TRIGGER_LABELS[t]}
						</option>
					))}
				</select>
			</div>
			<div>
				<Label htmlFor="rr-group">{m.RESPONSE_FIELD_GROUP}</Label>
				<select
					id="rr-group"
					className={SELECT}
					value={rule.groupBy}
					onChange={(e) => {
						const groupBy = e.target.value as ResponseRuleInput["groupBy"];
						setRule((r) => ({ ...r, groupBy, action: groupBy === "client_ip" ? r.action : "alert" }));
					}}
				>
					{groups.map((g) => (
						<option key={g} value={g}>
							{m.RESPONSE_GROUP_LABELS[g]}
						</option>
					))}
				</select>
			</div>
			{/* SHIELD: RASP triggers — what the trigger counts, and where an address comes from. */}
			{TRIGGER_FILTERS[rule.trigger] ? (
				<fieldset className="md:col-span-3">
					<legend className="text-sm font-medium">{rule.trigger === "waf_matches" ? m.RESPONSE_FIELD_FILTER_WAF : m.RESPONSE_FIELD_FILTER_RASP}</legend>
					<div className="mt-1 flex flex-wrap gap-3">
						{(TRIGGER_FILTERS[rule.trigger] ?? []).map((v) => (
							<label key={v} className="flex items-center gap-1.5 text-sm">
								<Checkbox
									checked={(rule.filter ?? []).includes(v)}
									onCheckedChange={(on) => set("filter", on === true ? Array.from(new Set([...(rule.filter ?? []), v])) : (rule.filter ?? []).filter((x) => x !== v))}
									aria-label={filterLabel(rule.trigger, v)}
								/>
								{filterLabel(rule.trigger, v)}
							</label>
						))}
					</div>
					{rule.trigger === "rasp_attacks" ? <p className={`mt-1 ${MUTED}`}>{m.RESPONSE_RASP_TRIGGER_HINT}</p> : null}
				</fieldset>
			) : null}
			<div>
				<Label htmlFor="rr-threshold">{m.RESPONSE_FIELD_THRESHOLD}</Label>
				{number("threshold")}
			</div>
			<div>
				<Label htmlFor="rr-windowSeconds">{m.RESPONSE_FIELD_WINDOW}</Label>
				{number("windowSeconds")}
			</div>
			<div>
				<Label htmlFor="rr-action">{m.RESPONSE_FIELD_ACTION}</Label>
				<select id="rr-action" className={SELECT} value={rule.action} onChange={(e) => set("action", e.target.value as ResponseRuleInput["action"])}>
					{(["alert", "challenge", "block"] as const).map((a) => (
						<option key={a} value={a} disabled={addressOnly && a !== "alert"}>
							{m.RESPONSE_ACTION_LABELS[a]}
						</option>
					))}
				</select>
				{addressOnly ? <p className={`mt-1 ${MUTED}`}>{m.RESPONSE_ACTION_NEEDS_ADDRESS}</p> : null}
			</div>
			<div>
				<Label htmlFor="rr-mode">{m.RESPONSE_FIELD_MODE}</Label>
				<select id="rr-mode" className={SELECT} value={rule.mode} onChange={(e) => set("mode", e.target.value as ResponseRuleInput["mode"])}>
					{RESPONSE_MODES.map((mode) => (
						<option key={mode} value={mode}>
							{m.RESPONSE_MODE_LABELS[mode]}
						</option>
					))}
				</select>
			</div>
			<div>
				<Label htmlFor="rr-blockTtlMinutes">{m.RESPONSE_FIELD_TTL}</Label>
				{number("blockTtlMinutes")}
			</div>
			<div>
				<Label htmlFor="rr-cooldownMinutes">{m.RESPONSE_FIELD_COOLDOWN}</Label>
				{number("cooldownMinutes")}
			</div>
			<div className="flex items-end gap-2 pb-2">
				<Checkbox id="rr-approval" checked={rule.requireApproval} onCheckedChange={(v) => set("requireApproval", v === true)} />
				<Label htmlFor="rr-approval">{m.RESPONSE_FIELD_APPROVAL}</Label>
			</div>
			<div className="flex justify-end gap-2 md:col-span-3">
				<Button variant="outline" size="sm" onClick={onCancel} disabled={busy}>
					{m.RESPONSE_CANCEL}
				</Button>
				<Button size="sm" onClick={submit} disabled={busy}>
					{busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null}
					{m.RESPONSE_SAVE}
				</Button>
			</div>
		</div>
	);
}

function AiSettings({ settings, canManage, onSaved }: { settings: ResponseSettingsView; canManage: boolean; onSaved: () => void }) {
	const m = getMessage();
	const [draft, setDraft] = useState(settings);
	useEffect(() => setDraft(settings), [settings]);
	const { send, busy } = useSend(onSaved);
	const toggleAction = (a: AiAction, on: boolean) => setDraft((d) => ({ ...d, aiActions: on ? Array.from(new Set([...d.aiActions, a])) : d.aiActions.filter((x) => x !== a) }));
	// SHIELD: Protection settings sub-tabs — inside Protection settings the section's save bar saves this form (the same
	// PUT) and leaving with unsaved edits asks first; anywhere else the Save button stays.
	const pick = (s: ResponseSettingsView) => ({ aiAutoBlock: s.aiAutoBlock, aiThreshold: s.aiThreshold, aiActions: s.aiActions });
	const saveAi = () => send("PUT", "/api/response-rules/settings", { aiAutoBlock: draft.aiAutoBlock, aiThreshold: draft.aiThreshold, aiActions: draft.aiActions }, m.RESPONSE_AI_SAVED);
	const inBar = useUnsavedForm("responses-ai", {
		label: m.SR_UNSAVED_FORM_LABELS.responsesAi,
		dirty: canManage && JSON.stringify(pick(draft)) !== JSON.stringify(pick(settings)),
		saving: busy,
		save: saveAi,
		discard: () => setDraft(settings),
	});
	return (
		<Card>
			<CardHeader className="pb-2">
				<CardTitle className="flex items-center gap-2 text-base">
					<Sparkles className="h-4 w-4" />
					{m.RESPONSE_AI_TITLE}
				</CardTitle>
				<p className={MUTED}>{m.RESPONSE_AI_DESCRIPTION}</p>
			</CardHeader>
			<CardContent className="space-y-3">
				<div className="flex items-center gap-2">
					<Switch id="rr-ai" checked={draft.aiAutoBlock} disabled={!canManage} onCheckedChange={(v) => setDraft((d) => ({ ...d, aiAutoBlock: v }))} />
					<Label htmlFor="rr-ai">{m.RESPONSE_AI_ENABLE}</Label>
				</div>
				<div className={draft.aiAutoBlock ? "space-y-3" : "space-y-3 opacity-50"}>
					<div>
						<p className="mb-2 text-sm">{m.RESPONSE_AI_THRESHOLD(draft.aiThreshold)}</p>
						<Slider
							min={RESPONSE_LIMITS.minAiThreshold}
							max={RESPONSE_LIMITS.maxAiThreshold}
							step={0.01}
							value={[draft.aiThreshold]}
							disabled={!canManage || !draft.aiAutoBlock}
							onValueChange={(v) => setDraft((d) => ({ ...d, aiThreshold: v[0] ?? d.aiThreshold }))}
						/>
					</div>
					<div className="flex flex-wrap items-center gap-4">
						<span className="text-sm">{m.RESPONSE_AI_ACTIONS}</span>
						{AI_ACTIONS.map((a) => (
							<span key={a} className="flex items-center gap-2">
								<Checkbox id={`rr-ai-${a}`} checked={draft.aiActions.includes(a)} disabled={!canManage || !draft.aiAutoBlock} onCheckedChange={(v) => toggleAction(a, v === true)} />
								<Label htmlFor={`rr-ai-${a}`}>{m.RESPONSE_ACTION_LABELS[a]}</Label>
							</span>
						))}
					</div>
				</div>
				{canManage ? (
					inBar ? null : (
						<Button size="sm" disabled={busy} onClick={saveAi}>
							{m.RESPONSE_SAVE}
						</Button>
					)
				) : (
					<p className={MUTED}>{m.RESPONSE_AI_READ_ONLY}</p>
				)}
			</CardContent>
		</Card>
	);
}

function VerdictText({ action }: { action: ResponseActionView }) {
	const m = getMessage();
	const v = action.aiVerdict;
	if (!v) return <span className={MUTED}>—</span>;
	if ("unavailable" in v) return <span className={MUTED}>{m.RESPONSE_AI_UNAVAILABLE(v.unavailable)}</span>;
	return <span>{m.RESPONSE_AI_VERDICT(v.isAttack, v.confidence, v.category)}</span>;
}

function ActionDetails({ action, onClose }: { action: ResponseActionView | null; onClose: () => void }) {
	const m = getMessage();
	const v = action?.aiVerdict;
	return (
		<Sheet open={!!action} onOpenChange={(open) => (!open ? onClose() : undefined)}>
			<SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
				{action ? (
					<>
						<SheetHeader>
							<SheetTitle>{action.ruleName}</SheetTitle>
							<SheetDescription>
								{m.RESPONSE_GROUP_LABELS[action.targetKind]} {action.target}
							</SheetDescription>
						</SheetHeader>
						<div className="mt-4 space-y-4 text-sm">
							<p>{m.RESPONSE_DETAIL_WINDOW(action.observed, action.threshold, action.windowSeconds)}</p>
							{action.targetKind === "client_ip" ? (
								<div className="flex flex-wrap gap-2">
									{responseTargetActorHref(action.targetKind, action.target) ? (
										<Button size="sm" variant="outline" asChild>
											<Link href={responseTargetActorHref(action.targetKind, action.target)!}>{m.SECDRILL_OPEN_ACTOR}</Link>
										</Button>
									) : null}
									<Button size="sm" variant="outline" asChild>
										<Link href={wafClientHref(action.target, windowCovering(new Date(new Date(action.createdAt).getTime() - action.windowSeconds * 1000).toISOString()))}>{m.SECDRILL_OPEN_CLIENT_EVENTS}</Link>
									</Button>
								</div>
							) : null}
							<div>
								<p className="mb-1 font-medium">{m.RESPONSE_DETAIL_COUNTS}</p>
								<dl className="grid grid-cols-2 gap-x-4 gap-y-1">
									{Object.entries(action.summary).map(([k, n]) => (
										<div key={k} className="contents">
											<dt className={MUTED}>{m.RESPONSE_COUNT_LABELS[k] ?? k}</dt>
											<dd className="text-right tabular-nums">{n.toLocaleString()}</dd>
										</div>
									))}
								</dl>
							</div>
							<div>
								<p className="mb-1 font-medium">{m.RESPONSE_COL_AI}</p>
								<VerdictText action={action} />
								{v && !("unavailable" in v) && v.reasoning ? (
									<p className="mt-1 text-stone-600 dark:text-stone-400">
										{m.RESPONSE_AI_REASONING}: {v.reasoning}
									</p>
								) : null}
							</div>
							{action.reason ? (
								<div>
									<p className="mb-1 font-medium">{action.reason === "rasp_edge_only" ? m.RESPONSE_DETAIL_NOTE : m.RESPONSE_DETAIL_REASON}</p>
									<p>{m.RESPONSE_REASON_LABELS[action.reason] ?? action.reason}</p>
									{action.reason === "rasp_edge_only" && action.summary.unattributed ? <p className={`mt-1 ${MUTED}`}>{m.RESPONSE_UNATTRIBUTED(action.summary.unattributed)}</p> : null}
								</div>
							) : null}
							<p className={MUTED}>
								{m.RESPONSE_DECIDED_BY[action.decidedBy]} · {m.RESPONSE_ACTION_LABELS[action.intended]} · {m.RESPONSE_MODE_LABELS[action.mode]}
							</p>
						</div>
					</>
				) : null}
			</SheetContent>
		</Sheet>
	);
}

/**
 * SHIELD: one rules engine — the parts of this screen, shown where they belong
 * now: the activity (what triggered rules did) on the Rules tab, the safety
 * note, allow list and AI judge in Protection settings. `rules` is the old
 * one-rule-at-a-time list (triggered rules are edited in the Rules table).
 * `ruleId`: only that rule's activity (a rule's drill-down). All when omitted.
 */
export type ResponseSection = "safety" | "allow" | "ai" | "rules" | "activity";

export default function ResponseRules({ sections, ruleId = null }: { sections?: ResponseSection[]; ruleId?: string | null } = {}) {
	const m = getMessage();
	const show = (s: ResponseSection) => !sections || sections.includes(s);
	const { data, error, isLoading, fireRequest } = useFetchWrapper<ResponseOverview>();
	const load = useCallback(() => fireRequest({ requestType: "GET", url: "/api/response-rules" }), [fireRequest]);
	useEffect(() => {
		load();
	}, [load]);
	const { send, busy: sending } = useSend(load);
	const [savingRule, setSavingRule] = useState(false);
	const busy = sending || savingRule;
	const [editing, setEditing] = useState<{ id: string | null; rule: ResponseRuleInput } | null>(null);
	const [allowValue, setAllowValue] = useState("");
	const [allowNote, setAllowNote] = useState("");
	const [detail, setDetail] = useState<ResponseActionView | null>(null);
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const t = setInterval(() => setNow(Date.now()), 15_000);
		return () => clearInterval(t);
	}, []);

	const canManage = !!data?.canManage;
	const actions = useMemo(() => (data?.actions ?? []).filter((a) => !ruleId || a.ruleId === ruleId), [data, ruleId]);
	// SHIELD: security drill-down — ?action=<id> opens that action's detail (from the risk page, the stream, the actor view).
	useEffect(() => {
		if (typeof window === "undefined" || !actions.length) return;
		const wanted = new URLSearchParams(window.location.search).get("action");
		const found = wanted ? actions.find((a) => a.id === wanted) : undefined;
		if (found) setDetail(found);
	}, [actions]);

	if (isLoading && !data) {
		return (
			<div className="flex items-center gap-2 p-4 text-sm text-stone-500">
				<Loader2 className="h-4 w-4 animate-spin" />
			</div>
		);
	}
	// SHIELD: Protection settings sub-tabs — the error says so with a retry.
	if (error && !data) {
		return (
			<div role="alert" className="flex items-center gap-3 p-4 text-sm text-rose-600 dark:text-rose-400">
				<p>{m.RESPONSE_LOAD_FAILED}</p>
				<Button size="sm" variant="outline" onClick={() => load()}>
					{m.SR_RETRY}
				</Button>
			</div>
		);
	}
	if (!data) return null;

	const addAllow = (value: string) => {
		const parsed = parseAllowValue(value);
		if (!parsed) {
			toast.error(m.RESPONSE_ALLOW_INVALID);
			return;
		}
		send("POST", "/api/response-rules/allow-list", { value: parsed, note: allowNote || null }, m.RESPONSE_ALLOW_ADDED, () => {
			setAllowValue("");
			setAllowNote("");
		});
	};
	// SHIELD: one rules engine — rules are saved in the rule set (threshold rules); the old routes only read them.
	const changeRule = async (change: ThresholdChange, success: string, after?: () => void) => {
		setSavingRule(true);
		const res = await saveThresholdChange(change);
		setSavingRule(false);
		if (!res.ok) {
			toast.error(res.err);
			return;
		}
		toast.success(res.submittedForApproval ? m.SR_SUBMITTED : success);
		after?.();
		load();
	};
	const saveRule = (rule: ResponseRuleInput) => {
		if (!editing) return;
		void changeRule({ op: "save", id: editing.id, input: rule }, m.RESPONSE_RULE_SAVED, () => setEditing(null));
	};
	const act = (a: ResponseActionView, op: "undo" | "approve" | "reject") => send("POST", `/api/response-rules/actions/${encodeURIComponent(a.id)}`, { op }, m.RESPONSE_DONE);
	const toggle = (r: ResponseRuleView) => {
		const { id, lastFiredAt: _l, updatedAt: _u, ...input } = r;
		void changeRule({ op: "save", id, input: { ...input, enabled: !r.enabled } }, m.RESPONSE_RULE_SAVED);
	};

	return (
		<div className="flex flex-col gap-4">
			{show("safety") ? (
			<div className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200">
				<p className="flex items-center gap-2 font-medium">
					<ShieldCheck className="h-4 w-4" />
					{m.RESPONSE_SAFETY_TITLE}
				</p>
				<p className="mt-1">{m.RESPONSE_SAFETY_BODY}</p>
				{data.callerAddress ? <p className="mt-1">{m.RESPONSE_YOUR_ADDRESS(data.callerAddress)}</p> : null}
			</div>
			) : null}

			{show("allow") ? (
			<Card>
				<CardHeader className="pb-2">
					<CardTitle className="text-base">{m.RESPONSE_ALLOW_TITLE}</CardTitle>
					<p className={MUTED}>{m.RESPONSE_ALLOW_DESCRIPTION}</p>
				</CardHeader>
				<CardContent className="space-y-3">
					{canManage ? (
						<div className="flex flex-col gap-2 md:flex-row">
							<Input aria-label={m.RESPONSE_ALLOW_TITLE} placeholder={m.RESPONSE_ALLOW_PLACEHOLDER} value={allowValue} onChange={(e) => setAllowValue(e.target.value)} />
							<Input aria-label={m.RESPONSE_ALLOW_NOTE_PLACEHOLDER} placeholder={m.RESPONSE_ALLOW_NOTE_PLACEHOLDER} value={allowNote} maxLength={RESPONSE_LIMITS.note} onChange={(e) => setAllowNote(e.target.value)} />
							<Button size="sm" className="shrink-0" disabled={busy || !allowValue.trim()} onClick={() => addAllow(allowValue)}>
								<Plus className="mr-1 h-3.5 w-3.5" />
								{m.RESPONSE_ALLOW_ADD}
							</Button>
							{data.callerAddress && !data.allowList.some((e) => e.value === data.callerAddress) ? (
								<Button size="sm" variant="outline" className="shrink-0" disabled={busy} onClick={() => addAllow(data.callerAddress as string)}>
									{m.RESPONSE_ALLOW_ADD_MINE}
								</Button>
							) : null}
						</div>
					) : null}
					{data.allowList.length ? (
						<ul className="divide-y divide-stone-200 rounded-md border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
							{data.allowList.map((e) => (
								<li key={e.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
									<span className="font-mono">{e.value}</span>
									<span className={`flex-1 truncate ${MUTED}`}>{e.note}</span>
									{canManage ? (
										<Button size="sm" variant="ghost" aria-label={m.RESPONSE_REMOVE} disabled={busy} onClick={() => send("DELETE", `/api/response-rules/allow-list?id=${encodeURIComponent(e.id)}`, undefined, m.RESPONSE_DONE)}>
											<Trash2 className="h-3.5 w-3.5" />
										</Button>
									) : null}
								</li>
							))}
						</ul>
					) : (
						<p className={MUTED}>{m.RESPONSE_ALLOW_EMPTY}</p>
					)}
				</CardContent>
			</Card>

			) : null}

			{show("ai") ? <AiSettings settings={data.settings} canManage={canManage} onSaved={load} /> : null}

			{show("rules") ? (
			<Card>
				<CardHeader className="flex flex-row items-center justify-between pb-2">
					<CardTitle className="text-base">{m.RESPONSE_RULES_TITLE}</CardTitle>
					{canManage && !editing ? (
						<Button size="sm" onClick={() => setEditing({ id: null, rule: newRule() })}>
							<Plus className="mr-1 h-3.5 w-3.5" />
							{m.RESPONSE_NEW_RULE}
						</Button>
					) : null}
				</CardHeader>
				<CardContent className="space-y-3">
					{editing ? <RuleForm initial={editing.rule} busy={busy} onCancel={() => setEditing(null)} onSave={saveRule} /> : null}
					{data.rules.length ? (
						<div className="overflow-x-auto">
							<table className="w-full">
								<thead>
									<tr>
										<th className={TH}>{m.RESPONSE_FIELD_NAME}</th>
										<th className={TH}>{m.RESPONSE_FIELD_TRIGGER}</th>
										<th className={TH}>{m.RESPONSE_FIELD_ACTION}</th>
										<th className={TH}>{m.RESPONSE_FIELD_MODE}</th>
										<th className={TH}>{m.RESPONSE_FIELD_ENABLED}</th>
										<th className={TH} />
									</tr>
								</thead>
								<tbody className="divide-y divide-stone-200 dark:divide-stone-800">
									{data.rules.map((r) => (
										// SHIELD: security rules engine — the Rules page links a response rule's blocks here.
										<tr key={r.id} id={`response-rule-${r.id}`}>
											<td className={TD}>{r.name}</td>
											<td className={TD}>
												{m.RESPONSE_RULE_SUMMARY(m.RESPONSE_TRIGGER_LABELS[r.trigger], r.threshold, r.windowSeconds, m.RESPONSE_GROUP_LABELS[r.groupBy])}
												{r.filter?.length ? <span className={`block ${MUTED}`}>{m.RESPONSE_FILTER_SUMMARY(r.filter.map((v) => filterLabel(r.trigger, v)).join(", "))}</span> : null}
											</td>
											<td className={TD}>
												{m.RESPONSE_ACTION_LABELS[r.action]}
												{r.action !== "alert" ? <span className={`block ${MUTED}`}>{m.RESPONSE_TTL_LEFT(r.blockTtlMinutes * 60)}</span> : null}
											</td>
											<td className={TD}>{m.RESPONSE_MODE_LABELS[r.mode]}</td>
											<td className={TD}>
												<Switch checked={r.enabled} disabled={!canManage || busy} aria-label={m.RESPONSE_FIELD_ENABLED} onCheckedChange={() => toggle(r)} />
											</td>
											<td className={`${TD} whitespace-nowrap text-right`}>
												{canManage ? (
													<>
														<Button size="sm" variant="ghost" onClick={() => setEditing({ id: r.id, rule: r })}>
															{m.RESPONSE_EDIT}
														</Button>
														<Button
															size="sm"
															variant="ghost"
															disabled={busy}
															onClick={() => {
																if (window.confirm(m.RESPONSE_DELETE_CONFIRM(r.name))) void changeRule({ op: "delete", id: r.id }, m.RESPONSE_RULE_DELETED);
															}}
														>
															{m.RESPONSE_DELETE}
														</Button>
													</>
												) : null}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					) : !editing ? (
						<p className={MUTED}>{m.RESPONSE_RULES_EMPTY}</p>
					) : null}
					<p className={MUTED}>{m.RESPONSE_DELIVERY_NOTE}</p>
				</CardContent>
			</Card>
			) : null}

			{show("activity") ? (
			<Card>
				<CardHeader className="pb-2">
					<CardTitle className="text-base">{ruleId ? m.SR_THRESHOLD_HITS_TITLE : m.RESPONSE_ACTIVITY_TITLE}</CardTitle>
				</CardHeader>
				<CardContent>
					{actions.length ? (
						<div className="overflow-x-auto">
							<table className="w-full">
								<thead>
									<tr>
										<th className={TH}>{m.RESPONSE_COL_TIME}</th>
										<th className={TH}>{m.RESPONSE_COL_RULE}</th>
										<th className={TH}>{m.RESPONSE_COL_TARGET}</th>
										<th className={TH}>{m.RESPONSE_COL_OUTCOME}</th>
										<th className={TH}>{m.RESPONSE_COL_AI}</th>
										<th className={TH}>{m.RESPONSE_COL_TTL}</th>
										<th className={TH} />
									</tr>
								</thead>
								<tbody className="divide-y divide-stone-200 dark:divide-stone-800">
									{actions.map((a) => {
										const left = ttlRemainingSeconds(a, now);
										return (
											<tr key={a.id}>
												<td className={`${TD} whitespace-nowrap`}>{new Date(a.createdAt).toLocaleString()}</td>
												<td className={TD}>
													<a href={responseRuleHref(a.ruleId)} className="hover:underline">
														{a.ruleName}
													</a>
												</td>
												<td className={`${TD} font-mono`}>
													{responseTargetActorHref(a.targetKind, a.target) ? (
														<Link href={responseTargetActorHref(a.targetKind, a.target)!} className="text-sky-700 hover:underline dark:text-sky-400" title={m.SECDRILL_OPEN_ACTOR}>
															{a.target}
														</Link>
													) : (
														a.target
													)}
												</td>
												<td className={TD}>
													<span className={`rounded-md px-2 py-0.5 text-xs ${OUTCOME_TONE[a.outcome]}`}>{m.RESPONSE_OUTCOME_LABELS[a.outcome]}</span>
													{a.outcome === "monitored" ? <span className={`block ${MUTED}`}>{m.RESPONSE_ACTION_LABELS[a.intended]}</span> : null}
												</td>
												<td className={TD}>
													<VerdictText action={a} />
												</td>
												<td className={`${TD} whitespace-nowrap`}>{left !== null ? m.RESPONSE_TTL_LEFT(left) : "—"}</td>
												<td className={`${TD} whitespace-nowrap text-right`}>
													<Button size="sm" variant="ghost" onClick={() => setDetail(a)}>
														{m.RESPONSE_DETAILS}
													</Button>
													{canManage && left ? (
														<Button size="sm" variant="outline" disabled={busy} onClick={() => act(a, "undo")}>
															{m.RESPONSE_UNDO}
														</Button>
													) : null}
													{canManage && a.outcome === "pending_approval" ? (
														<>
															<Button size="sm" variant="outline" disabled={busy} onClick={() => act(a, "approve")}>
																{m.RESPONSE_APPROVE}
															</Button>
															<Button size="sm" variant="ghost" disabled={busy} onClick={() => act(a, "reject")}>
																{m.RESPONSE_REJECT}
															</Button>
														</>
													) : null}
												</td>
											</tr>
										);
									})}
								</tbody>
							</table>
						</div>
					) : (
						<p className={MUTED}>{ruleId ? m.SR_THRESHOLD_NO_ACTIVITY : m.RESPONSE_ACTIVITY_EMPTY}</p>
					)}
				</CardContent>
			</Card>
			) : null}
			<ActionDetails action={detail} onClose={() => setDetail(null)} />
		</div>
	);
}
