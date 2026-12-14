"use client";

// SHIELD: one rules engine — every rule in one table: those that act every
// time and those that act when something happens N times within a window
// (triggered rules, once response rules), with the blocks triggered rules
// have in force as rows of their own (countdown and Undo). Each row drills
// down: the rule, its hits, each hit and the requests behind it. Two
// permission sets stay as they were: triggered rules need Edge (collector)
// manage, every other rule also RASP (policies) manage; a person with only
// the first edits only triggered rules, and the page says why.
//
// SHIELD: security rules engine — Security → Application security → Rules.
// One ordered table of every rule in force across Edge WAF, RASP and the SDK,
// for one app or all of them: the engine's own rules (editable, reorderable,
// versioned; the old RASP and WAF settings custom rules are imported into
// them) and, read-through, the blocks response rules have in force. A save
// that needs a RASP setting changed asks first (setting-changes-dialog). The
// routes (app/api/security/rules) authorize, validate and compile; this page
// only shows and edits a draft until it is saved.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Lock, Pencil, Plus, RotateCcw, Search, Trash2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Toggle } from "@/components/base/toggle/toggle";
import getMessage from "@/constants/messages";
import { RASP_RULES_PATH, WAF_RULES_PATH } from "@/lib/security/waf-rasp-links";
import { RESPONSE_RULES_PATH } from "@/lib/platform/response-rules/links";
import { ruleEdgeEventsHref, ruleRaspEventsHref } from "@/lib/security/drill/rule-links";
import { intendedLayers, type RuleCompilation } from "@/lib/security/rules/compile";
import { isThresholdRule, randomRuleId, ruleContent, type ActionType, type ManagedGroups, type SecurityRule, type SecurityRuleSet } from "@/lib/security/rules/model";
import type { ResponseActionView, ResponseOverview } from "@/lib/platform/response-rules/shared";
import { DECOY_SYSTEM_RULE_ID, LAYER_FILTERS, settingsHref, TRIGGER_FILTERS, type LayerFilter, type TriggerFilter } from "@/lib/security/rules/view";
import ResponseRules from "@/components/(playground)/response-rules/response-rules";
import type { AppSettingChange } from "@/lib/security/rules/overrides";
import { matchesStatusFilter, ROW_STATUS_FILTERS, ruleStatus, type LayerPresence, type RowStatusFilter, type RuleStatus } from "@/lib/security/rules/status";
import { responseRuleHref, threatIntelHref, type HitsView, type ReadThroughRow, type RulesView } from "@/lib/security/rules/view";
import { LayerBadges } from "./category-picker";
import RuleEditor, { CompiledLayers } from "./rule-editor";
import RulesHistory from "./rules-history";
// SHIELD: one rules engine — the layer settings moved to the hub's Protection settings tab.
import SettingChangesDialog from "./setting-changes-dialog";
// SHIELD: AI Defense — suggested rule changes (false positives, missing blocks, virtual patches), opened as drafts.
import SuggestedChanges from "./suggested-changes";
import SignInGapsDialog, { SignInGapsBanner } from "./sign-in-gaps";

import type { GapInstance, SignInGap } from "@/lib/security/rules/sign-in-coverage";
import { actionText, api, edgeFirewallPeerText, edgeFirewallTargetText, forText, modeText, sgSourceText, sourceText, targetText, triggerText, whenText } from "./rule-text";

const TH = "px-3 py-2 text-left text-xs font-medium text-tertiary";
const TD = "px-3 py-2 align-top text-sm text-text-secondary";
const SELECT = "h-9 rounded-lg bg-bg-primary px-3 text-sm text-text-primary ring-1 ring-border-primary outline-hidden focus:ring-2 focus:ring-brand";
const ACTION_COLOR: Record<string, "error" | "warning" | "success" | "gray" | "blue"> = { block: "error", challenge: "warning", allow: "success", monitor: "gray", disable: "blue", alert: "warning", require_sign_in: "blue" };
const STATUS_COLOR = { enforced: "success", report_only: "warning", not_enforced: "error", not_applicable: "gray" } as const;
// SHIELD: the row's own status (status.ts): a rule no layer enforces never looks active.
const ROW_STATUS_COLOR = { enforced: "success", partial: "warning", report_only: "gray", not_installed: "error", not_enforced: "error", off: "gray" } as const;

// SHIELD: one rules engine — the layer settings are the hub's Protection settings tab now.
const TABS = ["rules", "groups", "history"] as const;
type Tab = (typeof TABS)[number];

// SHIELD: threat intel in Rules — a feed Edge blocks from links to its row in the Threat intel tab.
const SOURCE_HREF: Record<ReadThroughRow["source"], string> = { waf_settings: WAF_RULES_PATH, rasp_custom: RASP_RULES_PATH, response_rule: RESPONSE_RULES_PATH, threat_intel: threatIntelHref({ section: "feeds" }) };
const hrefOf = (r: ReadThroughRow) => (r.responseRuleId ? responseRuleHref(r.responseRuleId) : r.feedId ? threatIntelHref({ feed: r.feedId }) : SOURCE_HREF[r.source]);

const contentOf = (set: SecurityRuleSet) => JSON.stringify({ rules: set.rules.map(ruleContent), groups: set.groups });

function appliesTo(rule: SecurityRule, app: string | null) {
	return !app || !rule.target.apps.length || rule.target.apps.includes(app);
}

function layersOf(c: RuleCompilation | undefined, app: string | null) {
	if (!c) return [];
	const rasp = app ? c.rasp.filter((r) => r.app === app) : c.rasp;
	const raspStatus = rasp.some((r) => r.status === "enforced") ? "enforced" : rasp.some((r) => r.status === "report_only") ? "report_only" : rasp.some((r) => r.status === "not_enforced") ? "not_enforced" : "not_applicable";
	return [
		{ layer: "edge" as const, status: c.edge.status },
		{ layer: "rasp" as const, status: raspStatus as keyof typeof STATUS_COLOR, apps: rasp.filter((r) => r.status === "enforced" || r.status === "report_only").length, of: rasp.length },
		{ layer: "sdk_guard" as const, status: c.sdkGuard.status },
		// SHIELD: network layer.
		{ layer: "network" as const, status: c.network?.status ?? "not_applicable" },
		// SHIELD: host agent.
		{ layer: "host" as const, status: c.host?.status ?? "not_applicable" },
		// SHIELD: Defend (the app-protection API).
		{ layer: "sdk_defend" as const, status: c.defend?.status ?? "not_applicable" },
		// SHIELD: Edge firewall rules — Edge's packet firewall.
		{ layer: "edge_firewall" as const, status: c.edgeFirewall?.status ?? "not_applicable" },
	].filter((l) => l.status !== "not_applicable");
}

/** SHIELD: one rules engine — hits of a triggered rule: what it did in the last day, from the activity. */
const DAY_MS = 86_400_000;

/** SHIELD: one rules engine — time left on an automatic block. */
function countdown(expiresAt: string, now: number): string {
	const m = getMessage();
	const left = Math.ceil((new Date(expiresAt).getTime() - now) / 1000);
	return left > 0 ? m.RESPONSE_TTL_LEFT(left) : m.SR_BLOCK_ENDED;
}

export default function SecurityRules({
	initialApp,
	initialDraft = null,
	initialRule = null,
	trigger = "all",
	openRuleId = null,
	onTrigger,
	initialLayer = "all",
}: {
	initialApp: string | null;
	initialDraft?: { expression: string; action: "block" | "monitor" } | null;
	/** SHIELD: AI Defense — a suggested rule (?draftRule=), opened in the editor; nothing is saved until a person saves. */
	initialRule?: SecurityRule | null;
	/** SHIELD: one rules engine — the trigger filter (?trigger=), and the rule opened from a link (?rule=). */
	trigger?: TriggerFilter;
	openRuleId?: string | null;
	onTrigger?: (t: TriggerFilter) => void;
	/** SHIELD: Edge firewall rules — the layer filter a link opens with (?layer=edge_firewall). */
	initialLayer?: LayerFilter;
}) {
	const m = getMessage();
	const [view, setView] = useState<RulesView | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [draft, setDraft] = useState<SecurityRuleSet | null>(null);
	const [hits, setHits] = useState<HitsView | null>(null);
	const [tab, setTab] = useState<Tab>("rules");
	const [app, setApp] = useState<string | null>(initialApp);
	const [search, setSearch] = useState("");
	const [layer, setLayer] = useState<LayerFilter>(initialLayer);
	const [action, setAction] = useState<"all" | ActionType>("all");
	const [enabled, setEnabled] = useState<"all" | "on" | "off">("all");
	const [statusFilter, setStatusFilter] = useState<RowStatusFilter>("all");
	const [expanded, setExpanded] = useState<string | null>(openRuleId);
	// SHIELD: one rules engine — what triggered rules did (their hits), and a clock for the blocks' countdown.
	const [activity, setActivity] = useState<ResponseActionView[] | null>(null);
	const [activityFailed, setActivityFailed] = useState(false);
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const t = setInterval(() => setNow(Date.now()), 15_000);
		return () => clearInterval(t);
	}, []);
	const [editing, setEditing] = useState<{ rule: SecurityRule | null } | null>(null);
	const [comment, setComment] = useState("");
	const [saving, setSaving] = useState(false);
	const [confirm, setConfirm] = useState<{ changes: AppSettingChange[]; digest: string } | null>(null);
	// SHIELD: identity-aware access — Edge instances that would not enforce a sign-in rule, acknowledged before saving.
	const [gapAck, setGapAck] = useState<{ instances: GapInstance[]; digest: string } | null>(null);
	const acks = useRef<{ settings?: string; gaps?: string }>({});

	const load = useCallback(async () => {
		const res = await api<RulesView>("GET", "/api/security/rules");
		if (!res.ok) {
			setLoadError(res.err);
			return;
		}
		setLoadError(null);
		setView(res.data);
		setDraft(res.data.set);
		const [h, r] = await Promise.all([api<HitsView>("GET", "/api/security/rules/hits"), api<ResponseOverview>("GET", "/api/response-rules")]);
		setHits(h.ok ? h.data : null);
		setActivity(r.ok ? r.data.actions : null);
		setActivityFailed(!r.ok);
	}, []);
	useEffect(() => {
		void load();
	}, [load]);
	const [draftOpened, setDraftOpened] = useState(false);
	useEffect(() => {
		if (draftOpened || !initialDraft || !view?.canManage) return;
		setDraftOpened(true);
		setEditing({
			rule: {
				id: randomRuleId(),
				name: m.RASP_RULES_FROM_DETECTION,
				enabled: true,
				threat: { kind: "rasp_expression", expression: initialDraft.expression, raspId: null },
				source: { kind: "any" },
				target: { apps: initialApp ? [initialApp] : [], paths: [], methods: [] },
				action: { type: initialDraft.action },
				enforcedAt: "rasp",
				note: "",
				changedAt: null,
				changedByUserId: null,
			},
		});
	}, [draftOpened, initialDraft, initialApp, view?.canManage, m.RASP_RULES_FROM_DETECTION]);
	// SHIELD: AI Defense — a suggested rule from a link opens in the editor, like a detection's draft.
	const [ruleOpened, setRuleOpened] = useState(false);
	useEffect(() => {
		if (ruleOpened || !initialRule || !view?.canManage) return;
		setRuleOpened(true);
		setEditing({ rule: initialRule });
	}, [ruleOpened, initialRule, view?.canManage]);

	// SHIELD: one rules engine — Undo on an automatic block ends it now (the response action route checks who may).
	const [undoing, setUndoing] = useState<string | null>(null);
	const undo = async (actionId: string) => {
		setUndoing(actionId);
		const res = await api<unknown>("POST", `/api/response-rules/actions/${encodeURIComponent(actionId)}`, { op: "undo" });
		setUndoing(null);
		if (!res.ok) {
			toast.error(res.err);
			return;
		}
		toast.success(m.RESPONSE_DONE);
		await load();
	};
	// A rule opened from a link (?rule=) is scrolled to once the table is there.
	useEffect(() => {
		if (!openRuleId || !view) return;
		document.getElementById(`rule-row-${openRuleId}`)?.scrollIntoView?.({ block: "center" });
	}, [openRuleId, view]);

	const dirty = !!view && !!draft && contentOf(view.set) !== contentOf(draft);
	const compiled = useMemo(() => new Map((view?.compiled ?? []).map((c) => [c.id, c])), [view]);
	const appNames = useMemo(() => (view?.apps ?? []).map((a) => a.name), [view]);

	if (loadError) {
		return (
			<div role="alert" className="flex flex-col items-start gap-3 rounded-xl p-6 ring-1 ring-border-secondary">
				<p className="text-sm text-error-primary">{loadError}</p>
				<Button size="sm" color="secondary" onPress={() => void load()}>
					{m.SR_RETRY}
				</Button>
			</div>
		);
	}
	if (!view || !draft) return <p className="p-4 text-sm text-tertiary">{m.SR_LOADING}</p>;

	// SHIELD: one rules engine — the two permission sets: every rule (both manage permissions) and triggered rules (Edge manage).
	const canEditEvery = view.canManage && !view.changeControl.frozen;
	const canEditThreshold = (view.canManageThreshold ?? view.canManage) && !view.changeControl.frozen;
	const canEdit = canEditEvery || canEditThreshold;
	const canEditRule = (r: SecurityRule) => (isThresholdRule(r) ? canEditThreshold : canEditEvery);
	const firedOf = (id: string) => (activity ?? []).filter((a) => a.ruleId === id && now - new Date(a.createdAt).getTime() < DAY_MS).length;
	const presence: LayerPresence = { edgeInstances: view.edge.instances.active, raspKnown: view.canReadRasp && !view.unavailable.includes("rasp") };
	const savedIds = new Set(view.set.rules.map((r) => r.id));
	const statusOf = (rule: SecurityRule) => ruleStatus(rule, savedIds.has(rule.id) ? compiled.get(rule.id) : undefined, app, presence);
	const setRules = (rules: SecurityRule[]) => setDraft({ ...draft, rules });
	const setGroups = (groups: ManagedGroups) => setDraft({ ...draft, groups });
	const move = (id: string, by: -1 | 1) => {
		const i = draft.rules.findIndex((r) => r.id === id);
		const j = i + by;
		if (i < 0 || j < 0 || j >= draft.rules.length) return;
		const rules = [...draft.rules];
		[rules[i], rules[j]] = [rules[j], rules[i]];
		setRules(rules);
	};
	const save = async (more: { settings?: string; gaps?: string } = {}) => {
		const ack = { ...acks.current, ...more };
		acks.current = ack;
		setSaving(true);
		const res = await api<{ version?: number; submittedForApproval?: boolean; settingChanges?: unknown[] }>("PUT", "/api/security/rules", {
			...draft,
			baseHash: view.hash,
			...(comment.trim() ? { changeComment: comment.trim() } : {}),
			...(ack.settings ? { confirmSettingChanges: ack.settings } : {}),
			...(ack.gaps ? { acknowledgeSignInGaps: ack.gaps } : {}),
		});
		setSaving(false);
		if (!res.ok) {
			// SHIELD: some Edge instances cannot enforce a sign-in rule: say which, save only once the person acknowledges.
			if (res.status === 409 && res.data?.code === "edge_cannot_enforce_sign_in" && Array.isArray(res.data.instances) && typeof res.data.digest === "string") {
				setConfirm(null);
				setGapAck({ instances: res.data.instances as GapInstance[], digest: res.data.digest });
				return;
			}
			setGapAck(null);
			// The rules need RASP settings changed: show exactly what, and save only once the person confirms.
			if (res.status === 409 && res.data?.code === "confirm_setting_changes" && Array.isArray(res.data.settingChanges) && typeof res.data.digest === "string") {
				setConfirm({ changes: res.data.settingChanges as AppSettingChange[], digest: res.data.digest });
				return;
			}
			setConfirm(null);
			toast.error(res.err);
			return;
		}
		setConfirm(null);
		setGapAck(null);
		acks.current = {};
		const changed = res.data.settingChanges?.length ?? 0;
		toast.success(res.data.submittedForApproval ? m.SR_SUBMITTED : changed ? m.SR_SAVED_WITH_CHANGES(changed) : m.SR_SAVED(res.data.version ?? view.version));
		setComment("");
		await load();
	};

	const q = search.trim().toLowerCase();
	const fwInstances = view.edgeFirewall?.instances ?? [];
	const rows = draft.rules
		.map((rule, index) => ({ rule, index }))
		// SHIELD: one rules engine — Every time / Triggered.
		.filter(({ rule }) => trigger === "all" || (trigger === "threshold") === isThresholdRule(rule))
		.filter(({ rule }) => appliesTo(rule, app))
		.filter(({ rule }) => action === "all" || rule.action.type === action)
		.filter(({ rule }) => enabled === "all" || (enabled === "on") === rule.enabled)
		.filter(({ rule }) => layer === "all" || (isThresholdRule(rule) ? layer === "edge" && rule.action.type !== "alert" : layersOf(compiled.get(rule.id), app).some((l) => l.layer === layer)))
		.filter(({ rule }) => matchesStatusFilter(statusOf(rule), statusFilter))
		.filter(({ rule }) => !q || [rule.name, whenText(rule), triggerText(rule), sourceText(rule.source), targetText(rule), rule.note, ...(rule.threat.kind === "edge_firewall" ? [edgeFirewallPeerText(rule), edgeFirewallTargetText(rule, fwInstances), rule.threat.edgeId ?? ""] : [])].join(" ").toLowerCase().includes(q));
	// SHIELD: Edge firewall rules — the built-in decoy rule: one locked row, shown while the filters allow it.
	const systemShown =
		(statusFilter === "all" || statusFilter === "enforced") &&
		trigger !== "threshold" &&
		(layer === "all" || layer === "edge") &&
		(action === "all" || action === "block") &&
		enabled !== "off" &&
		(!q || [m.SR_SYSTEM_DECOY_NAME, m.SR_SYSTEM_DECOY_WHEN, m.SR_SYSTEM_RULE].join(" ").toLowerCase().includes(q));
	const readThrough = view.readThrough
		.filter(() => statusFilter === "all")
		// SHIELD: one rules engine — automatic blocks are triggered rules' doing; the old lists are every-time rules.
		.filter((r) => trigger === "all" || (trigger === "threshold") === (r.source === "response_rule"))
		.filter((r) => layer === "all" || r.layer === layer)
		.filter((r) => action === "all" || r.action === action)
		.filter((r) => enabled === "all" || (enabled === "on") === r.enabled)
		.filter((r) => !q || `${r.kind === "threat_feed" ? m.SR_THREAT_FEED_ROW(r.name) : r.name} ${r.match}`.toLowerCase().includes(q));
	const changedBy = (r: SecurityRule) => (r.changedByUserId ? view.people[r.changedByUserId] ?? m.SR_SOMEONE : null);
	const hitText = (rule: SecurityRule) => {
		const id = rule.id;
		if (isThresholdRule(rule)) return activity ? m.SR_THRESHOLD_FIRED_DAY(firedOf(id)) : "—";
		// SHIELD: Edge firewall rules — packets each instance counted (its heartbeat).
		if (rule.threat.kind === "edge_firewall") {
			const per = view.edgeFirewall?.hits[id];
			return per?.length ? m.SR_FW_HITS(per.reduce((n, h) => n + h.packets, 0)) : "—";
		}
		const h = hits?.rules[id];
		if (!h) return "—";
		const parts = [h.edge !== null ? m.SR_HITS_EDGE(h.edge) : null, h.rasp !== null ? m.SR_HITS_RASP(h.rasp) : null].filter(Boolean);
		return parts.length ? parts.join(" · ") : "—";
	};

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-3">
				<label className="flex items-center gap-2 text-sm text-text-secondary">
					<span>{m.SR_APP_PICKER}</span>
					<select className={SELECT} value={app ?? ""} onChange={(e) => setApp(e.target.value || null)}>
						<option value="">{m.SR_ALL_APPS}</option>
						{appNames.map((a) => (
							<option key={a} value={a}>
								{a}
							</option>
						))}
					</select>
				</label>
				<div role="tablist" aria-label={m.SR_TABS_LABEL} className="flex gap-1 rounded-lg bg-bg-secondary p-1">
					{TABS.map((t) => (
						<button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`rounded-md px-3 py-1.5 text-sm font-medium ${tab === t ? "bg-bg-primary text-text-primary shadow-xs" : "text-tertiary hover:text-text-secondary"}`}>
							{m.SR_TAB_LABELS[t]}
						</button>
					))}
				</div>
			</div>

			{view.unavailable.length ? (
				<p role="status" className="rounded-lg bg-warning-secondary px-3 py-2 text-sm text-warning-primary">
					{m.SR_UNAVAILABLE(view.unavailable.map((u) => m.SR_PART_LABELS[u]).join(", "))}
				</p>
			) : null}
			{view.signInGaps?.length ? <SignInGapsBanner gaps={view.signInGaps as SignInGap[]} /> : null}
			{view.importPending ? (
				<p role="status" className="rounded-lg bg-warning-secondary px-3 py-2 text-sm text-warning-primary">
					{m.SR_IMPORT_PENDING}
				</p>
			) : null}
			{view.changeControl.frozen ? <p className="rounded-lg bg-warning-secondary px-3 py-2 text-sm text-warning-primary">{m.SR_FROZEN}</p> : null}
			{!view.canManage && !canEditThreshold ? <p className="text-sm text-tertiary">{m.SR_READ_ONLY}</p> : null}
			{/* SHIELD: one rules engine — one permission set but not the other: say which rules can be changed, and why. */}
			{!view.canManage && canEditThreshold ? (
				<p role="note" className="rounded-lg bg-bg-secondary px-3 py-2 text-sm text-text-secondary ring-1 ring-border-secondary">
					{m.SR_THRESHOLD_ONLY_NOTE}
				</p>
			) : null}

			{dirty ? (
				<div className="flex flex-wrap items-center gap-3 rounded-xl bg-bg-secondary p-3 ring-1 ring-border-secondary">
					<span className="text-sm font-medium text-text-primary">{m.SR_UNSAVED}</span>
					{view.changeControl.commentMode !== "off" ? (
						<div className="min-w-64 flex-1">
							<Input size="sm" aria-label={m.SR_COMMENT} placeholder={view.changeControl.commentMode === "required" ? m.SR_COMMENT_REQUIRED : m.SR_COMMENT} value={comment} onChange={setComment} maxLength={1000} />
						</div>
					) : null}
					{view.changeControl.requireApproval ? <span className="text-xs text-tertiary">{m.SR_NEEDS_APPROVAL}</span> : null}
					<div className="ml-auto flex gap-2">
						<Button size="sm" color="secondary" iconLeading={RotateCcw} onPress={() => setDraft(view.set)}>
							{m.SR_DISCARD}
						</Button>
						<Button size="sm" color="primary" isLoading={saving} isDisabled={!canEdit} onPress={() => {
							acks.current = {};
							void save();
						}}>
							{view.changeControl.requireApproval ? m.SR_SUBMIT : m.SR_SAVE}
						</Button>
					</div>
				</div>
			) : null}

			{tab === "rules" ? (
				<>
					{/* SHIELD: AI Defense — suggested changes, reviewed as drafts in the editor. */}
					<SuggestedChanges canManage={canEditEvery} onReview={(rule) => setEditing({ rule })} />
					{/* SHIELD: one rules engine — Every time / Triggered. */}
					<div role="group" aria-label={m.SR_TRIGGER_FILTER_LABEL} className="flex flex-wrap gap-2">
						{TRIGGER_FILTERS.map((t) => (
							<button
								key={t}
								type="button"
								aria-pressed={trigger === t}
								onClick={() => onTrigger?.(t)}
								className={`rounded-full px-3 py-1 text-xs font-medium ring-1 ${trigger === t ? "bg-bg-secondary text-text-primary ring-border-primary" : "text-tertiary ring-border-secondary hover:text-text-secondary"}`}
							>
								{m.SR_TRIGGER_FILTER_LABELS[t]}
								<span className="ml-1 text-tertiary">{t === "all" ? draft.rules.length : draft.rules.filter((r) => (t === "threshold") === isThresholdRule(r)).length}</span>
							</button>
						))}
					</div>
					{trigger === "threshold" ? <p className="text-sm text-tertiary">{m.SR_TRIGGERED_HINT}</p> : null}
					<div className="flex flex-wrap items-end gap-3">
						<div className="w-64">
							<Input size="sm" icon={Search} aria-label={m.SR_SEARCH} placeholder={m.SR_SEARCH} value={search} onChange={setSearch} />
						</div>
						<select aria-label={m.SR_FILTER_LAYER} className={SELECT} value={layer} onChange={(e) => setLayer(e.target.value as LayerFilter)}>
							<option value="all">{m.SR_FILTER_ALL_LAYERS}</option>
							{LAYER_FILTERS.filter((l) => l !== "all").map((l) => (
								<option key={l} value={l}>
									{m.SR_LAYER_LABELS[l]}
								</option>
							))}
						</select>
						<select aria-label={m.SR_FILTER_ACTION} className={SELECT} value={action} onChange={(e) => setAction(e.target.value as "all" | ActionType)}>
							<option value="all">{m.SR_FILTER_ALL_ACTIONS}</option>
							{(["block", "challenge", "allow", "monitor", "disable", "alert"] as const).map((a) => (
								<option key={a} value={a}>
									{m.SR_ACTION_LABELS[a]}
								</option>
							))}
						</select>
						<select aria-label={m.SR_FILTER_ENABLED} className={SELECT} value={enabled} onChange={(e) => setEnabled(e.target.value as "all" | "on" | "off")}>
							<option value="all">{m.SR_FILTER_ALL_STATES}</option>
							<option value="on">{m.SR_FILTER_ON}</option>
							<option value="off">{m.SR_FILTER_OFF}</option>
						</select>
						<select aria-label={m.SR_FILTER_STATUS} className={SELECT} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as RowStatusFilter)}>
							{ROW_STATUS_FILTERS.map((f) => (
								<option key={f} value={f}>
									{m.SR_STATUS_FILTER_LABELS[f]}
								</option>
							))}
						</select>
						<Button className="ml-auto" size="sm" color="primary" iconLeading={Plus} isDisabled={!canEdit} onPress={() => setEditing({ rule: null })}>
							{m.SR_ADD_RULE}
						</Button>
					</div>

					<div className="overflow-x-auto rounded-xl ring-1 ring-border-secondary">
						<table className="w-full min-w-[1200px]">
							<thead className="bg-bg-secondary">
								<tr>
									{/* SHIELD: one rules engine — When · Trigger · (from, target) · Then · For · Mode · Works at · Status. */}
									<th className={TH}>{m.SR_COL_PRIORITY}</th>
									<th className={TH}>{m.SR_COL_NAME}</th>
									<th className={TH}>{m.SR_COL_WHEN}</th>
									<th className={TH}>{m.SR_COL_TRIGGER}</th>
									<th className={TH}>{m.SR_COL_FROM}</th>
									<th className={TH}>{m.SR_COL_TARGET}</th>
									<th className={TH}>{m.SR_COL_THEN}</th>
									<th className={TH}>{m.SR_COL_FOR}</th>
									<th className={TH}>{m.SR_COL_MODE}</th>
									<th className={TH}>{m.SR_COL_WORKS_AT}</th>
									<th className={TH}>{m.SR_COL_STATUS}</th>
									<th className={TH}>{m.SR_COL_ENABLED}</th>
									<th className={TH}>{m.SR_COL_HITS}</th>
									<th className={TH}>{m.SR_COL_CHANGED}</th>
									<th className={TH}>
										<span className="sr-only">{m.SR_COL_ACTIONS}</span>
									</th>
								</tr>
							</thead>
							<tbody>
								{systemShown ? <DecoySystemRow /> : null}
								{!rows.length && !readThrough.length && !systemShown ? (
									<tr>
										<td colSpan={15} className="px-3 py-8 text-center text-sm text-tertiary">
											{draft.rules.length || view.readThrough.length ? m.SR_NO_MATCH : m.SR_EMPTY}
										</td>
									</tr>
								) : null}
								{rows.map(({ rule, index }) => {
									const c = compiled.get(rule.id);
									const open = expanded === rule.id;
									const saved = view.set.rules.some((r) => r.id === rule.id);
									return (
										<RuleRow
											key={rule.id}
											rule={rule}
											index={index}
											total={draft.rules.length}
											open={open}
											compiled={saved ? c : undefined}
											app={app}
											status={statusOf(rule)}
											hits={hitText(rule)}
											changedBy={changedBy(rule)}
											canEdit={canEditRule(rule)}
											saved={saved}
											fwInstances={fwInstances}
											fwHits={view.edgeFirewall?.hits[rule.id] ?? null}
											onToggleOpen={() => setExpanded(open ? null : rule.id)}
											onMove={(by) => move(rule.id, by)}
											onEnabled={(v) => setRules(draft.rules.map((r) => (r.id === rule.id ? { ...r, enabled: v } : r)))}
											onEdit={() => setEditing({ rule })}
											onDelete={() => setRules(draft.rules.filter((r) => r.id !== rule.id))}
										/>
									);
								})}
								{readThrough.map((r) => (
									<tr key={r.key} className="border-t border-border-secondary bg-bg-secondary/40" data-testid={r.kind === "threat_feed" ? "sr-threat-feed-row" : undefined}>
										<td className={TD}>—</td>
										<td className={TD}>{r.kind === "response_block" ? m.SR_FROM_RESPONSE_RULE(r.name) : r.kind === "threat_feed" ? m.SR_THREAT_FEED_ROW(r.name) : r.name}</td>
										<td colSpan={4} className={`${TD} font-mono text-xs break-all`}>
											{/* SHIELD: threat intel in Rules — a feed's row says how much of Edge's deny list is its, and that it is changed elsewhere. */}
											{r.kind === "threat_feed" ? (
												<>
													<span className="font-sans">{m.SR_THREAT_FEED_ENTRIES(r.entries ?? 0)}</span>
													<span className="block font-sans text-tertiary">{m.SR_THREAT_FEED_READ_ONLY}</span>
												</>
											) : (
												r.match
											)}
											{r.expiresAt ? <span className="block font-sans text-tertiary">{m.SR_RESPONSE_BLOCK_UNTIL(new Date(r.expiresAt).toLocaleString())}</span> : null}
										</td>
										<td className={TD}>
											<Badge size="sm" color={ACTION_COLOR[r.action] ?? "gray"}>
												{m.SR_ACTION_LABELS[r.action as ActionType] ?? r.action}
											</Badge>
										</td>
										{/* SHIELD: one rules engine — an automatic block counts down to its end. */}
										<td className={`${TD} text-xs whitespace-nowrap`}>{r.expiresAt ? countdown(r.expiresAt, now) : m.SR_FOR_PERMANENT}</td>
										<td className={`${TD} text-xs`}>{r.source === "response_rule" ? m.RESPONSE_MODE_LABELS.enforce : "—"}</td>
										<td className={TD}>
											{/* SHIELD: RASP checks in the rules engine — every row says its layer. */}
											<LayerBadges layers={[r.layer]} />
										</td>
										<td className={TD}>
											<span className="text-xs text-tertiary">{m.SR_READ_THROUGH_STATUS}</span>
										</td>
										<td className={TD}>{r.enabled ? m.SR_FILTER_ON : m.SR_FILTER_OFF}</td>
										<td className={TD}>{r.raspRuleId && hits ? m.SR_HITS_REPORTED(hits.raspRules[r.raspRuleId] ?? 0) : "—"}</td>
										<td className={TD}>
											<Link href={hrefOf(r)} className="text-brand-secondary underline-offset-2 hover:underline">
												{m.SR_READ_THROUGH_LABELS[r.source]}
											</Link>
										</td>
										<td className={TD}>
											{r.actionId && canEditThreshold ? (
												<Button size="xs" color="secondary" iconLeading={Undo2} isLoading={undoing === r.actionId} onPress={() => void undo(r.actionId as string)}>
													{m.RESPONSE_UNDO}
												</Button>
											) : null}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
					<p className="text-xs text-tertiary">{m.SR_TABLE_FOOTNOTE}</p>
					{/* SHIELD: one rules engine — everything triggered rules did, each hit down to its requests. */}
					{trigger !== "every_time" ? (
						<section aria-label={m.SR_TRIGGERED_ACTIVITY_TITLE} className="flex flex-col gap-2">
							<h3 className="text-sm font-semibold text-text-primary">{m.SR_TRIGGERED_ACTIVITY_TITLE}</h3>
							{activityFailed ? <p className="text-sm text-warning-primary">{m.SR_TRIGGERED_ACTIVITY_PARTIAL}</p> : null}
							<ResponseRules sections={["activity"]} />
						</section>
					) : null}
					{trigger !== "threshold" ? <EvaluatedOrder view={view} /> : null}
				</>
			) : null}

			{tab === "groups" ? <ManagedGroupsPanel view={view} groups={draft.groups} canEdit={canEditEvery} onChange={setGroups} /> : null}
			
			{tab === "history" ? <RulesHistory canEdit={canEditEvery} commentMode={view.changeControl.commentMode} onRolledBack={load} /> : null}

			{confirm ? <SettingChangesDialog changes={confirm.changes} saving={saving} onCancel={() => setConfirm(null)} onConfirm={() => void save({ settings: confirm.digest })} /> : null}
			{gapAck ? <SignInGapsDialog instances={gapAck.instances} saving={saving} onCancel={() => setGapAck(null)} onConfirm={() => void save({ gaps: gapAck.digest })} /> : null}

			{editing ? (
				<RuleEditor
					rule={editing.rule}
					app={app}
					apps={appNames}
					draft={draft}
					insertAt={draft.rules.length}
					canEveryTime={canEditEvery}
					canThreshold={canEditThreshold}
					startTriggered={trigger === "threshold"}
					edgeFirewall={{ ipSets: view.edgeFirewall?.ipSets ?? null, instances: fwInstances }}
					onClose={() => setEditing(null)}
					onApply={(r, extra = []) => {
						const at = draft.rules.findIndex((x) => x.id === r.id);
						// SHIELD: a paired preset's block goes right below its exception (first match wins).
						setRules(at >= 0 ? draft.rules.map((x) => (x.id === r.id ? r : x)) : [...draft.rules, r, ...extra]);
						setEditing(null);
					}}
				/>
			) : null}
		</div>
	);
}

function RuleRow(props: {
	rule: SecurityRule;
	index: number;
	total: number;
	open: boolean;
	compiled: RuleCompilation | undefined;
	app: string | null;
	status: RuleStatus | null;
	hits: string;
	changedBy: string | null;
	canEdit: boolean;
	/** SHIELD: one rules engine — the rule is in the saved set (a triggered rule's hits exist only then). */
	saved: boolean;
	/** SHIELD: Edge firewall rules — the instances (for names) and this rule's packets per instance. */
	fwInstances: { id: string; name: string }[];
	fwHits: { instance: string; packets: number }[] | null;
	onToggleOpen: () => void;
	onMove: (by: -1 | 1) => void;
	onEnabled: (v: boolean) => void;
	onEdit: () => void;
	onDelete: () => void;
}) {
	const m = getMessage();
	const { rule, compiled } = props;
	const layers = layersOf(compiled, props.app);
	// SHIELD: one rules engine — a triggered rule: counted environment-wide, acting through Edge's lists or an alert, in no order.
	const triggered = isThresholdRule(rule);
	const fw = rule.threat.kind === "edge_firewall" ? rule.threat : null;
	return (
		<>
			<tr id={`rule-row-${rule.id}`} className="border-t border-border-secondary">
				<td className={TD}>
					<span className="font-mono">{triggered ? "—" : props.index + 1}</span>
					{/* SHIELD: Edge firewall rules — Edge orders its firewall rules by their own priority. */}
					{fw ? <span className="block text-xs whitespace-nowrap text-tertiary">{m.SR_FW_PRIORITY_CELL(fw.priority)}</span> : null}
				</td>
				<td className={TD}>
					<button className="flex items-start gap-1 text-left font-medium text-text-primary" onClick={props.onToggleOpen} aria-expanded={props.open}>
						{props.open ? <ChevronDown className="mt-0.5 size-4 shrink-0" /> : <ChevronRight className="mt-0.5 size-4 shrink-0" />}
						{rule.name}
					</button>
				</td>
				{/* SHIELD: network layer — a port rule's When names its port and protocol. */}
				<td className={`${TD} text-xs`}>{whenText(rule)}</td>
				<td className={`${TD} text-xs ${triggered ? "text-text-secondary" : "text-tertiary"}`}>{triggerText(rule)}</td>
				<td className={`${TD} font-mono text-xs`} title={triggered ? undefined : sourceText(rule.source)}>
					{triggered && rule.trigger ? m.RESPONSE_GROUP_LABELS[rule.trigger.per] : fw ? edgeFirewallPeerText(rule) : sgSourceText(rule.source)}
				</td>
				<td className={`${TD} text-xs text-tertiary`}>{triggered ? m.SR_THRESHOLD_TARGET : fw ? edgeFirewallTargetText(rule, props.fwInstances) : targetText(rule)}</td>
				<td className={TD}>
					<Badge size="sm" color={ACTION_COLOR[rule.action.type]}>
						{actionText(rule)}
					</Badge>
				</td>
				<td className={`${TD} text-xs whitespace-nowrap`}>{forText(rule)}</td>
				<td className={`${TD} text-xs`}>{modeText(rule)}</td>
				<td className={TD}>
					<div className="flex flex-wrap gap-1">
						{triggered ? (
							rule.action.type === "alert" ? (
								<span className="text-xs text-tertiary">{m.SR_THRESHOLD_ALERTS_ONLY}</span>
							) : (
								<LayerBadges layers={["edge"]} />
							)
						) : !compiled ? (
							<>
								<LayerBadges layers={intendedLayers(rule)} />
								<span className="text-xs text-tertiary">{m.SR_NOT_SAVED}</span>
							</>
						) : null}
						{!triggered && compiled && !layers.length ? <span className="text-xs text-error-primary">{m.SR_NOWHERE}</span> : null}
						{(triggered ? [] : layers).map((l) => (
							<Badge key={l.layer} size="sm" color={STATUS_COLOR[l.status]}>
								{m.SR_LAYER_LABELS[l.layer]}
								{"apps" in l && l.of ? ` ${l.apps}/${l.of}` : ""}
							</Badge>
						))}
					</div>
				</td>
				<td className={TD}>
					<RowStatusCell status={props.status} />
				</td>
				<td className={TD}>
					<Toggle size="sm" aria-label={m.SR_COL_ENABLED} isSelected={rule.enabled} isDisabled={!props.canEdit} onChange={props.onEnabled} />
				</td>
				<td className={`${TD} text-xs`}>{props.hits}</td>
				<td className={`${TD} text-xs`}>{rule.changedAt ? m.SR_CHANGED(props.changedBy ?? m.SR_SOMEONE, new Date(rule.changedAt).toLocaleString()) : "—"}</td>
				<td className={TD}>
					<div className="flex gap-1">
						{triggered ? null : (
							<>
								<Button size="xs" color="tertiary" iconLeading={ArrowUp} aria-label={m.SR_MOVE_UP} isDisabled={!props.canEdit || props.index === 0} onPress={() => props.onMove(-1)} />
								<Button size="xs" color="tertiary" iconLeading={ArrowDown} aria-label={m.SR_MOVE_DOWN} isDisabled={!props.canEdit || props.index === props.total - 1} onPress={() => props.onMove(1)} />
							</>
						)}
						<Button size="xs" color="tertiary" iconLeading={Pencil} aria-label={m.SR_EDIT_RULE} isDisabled={!props.canEdit} onPress={props.onEdit} />
						<Button size="xs" color="tertiary" iconLeading={Trash2} aria-label={m.SR_DELETE_RULE} isDisabled={!props.canEdit} onPress={props.onDelete} />
					</div>
				</td>
			</tr>
			{props.open ? (
				<tr className="border-t border-border-secondary bg-bg-secondary/40">
					<td />
					<td colSpan={14} className="px-3 py-3">
						{rule.note ? <p className="mb-2 text-sm text-text-secondary">{rule.note}</p> : null}
						{/* SHIELD: one rules engine — a triggered rule drills to its hits, each hit to its window counts and requests. */}
						{triggered ? (
							<div className="flex flex-col gap-2">
								<p className="text-sm text-text-secondary">{m.SR_THRESHOLD_EXPLAIN(whenText(rule), triggerText(rule), actionText(rule), forText(rule))}</p>
								{props.saved ? <ResponseRules sections={["activity"]} ruleId={rule.id} /> : <p className="text-xs text-tertiary">{m.SR_COMPILE_AFTER_SAVE}</p>}
							</div>
						) : compiled && fw ? (
							// SHIELD: Edge firewall rules — what each instance has in force, down to its packet count, and the instances' own reports.
							<div className="flex flex-col gap-2">
								<CompiledLayers compiled={compiled} />
								<div className="flex flex-col gap-1">
									<h4 className="text-xs font-medium text-tertiary">{m.SR_FW_HITS_TITLE}</h4>
									{props.fwHits?.length ? (
										<ul className="flex flex-col gap-0.5 text-xs text-text-secondary">
											{props.fwHits.map((h) => (
												<li key={h.instance} className="flex gap-2">
													<span className="font-mono">{h.instance}</span>
													<span>{m.SR_FW_HITS(h.packets)}</span>
												</li>
											))}
										</ul>
									) : (
										<p className="text-xs text-tertiary">{m.SR_FW_HITS_NONE}</p>
									)}
								</div>
								<div className="flex flex-wrap gap-3 text-xs">
									<Link href={settingsHref("edge_firewall")} className="text-brand-secondary underline-offset-2 hover:underline">
										{m.SR_FW_INSTANCE_REPORTS}
									</Link>
								</div>
							</div>
						) : compiled ? (
							<div className="flex flex-col gap-2">
								<CompiledLayers compiled={compiled} />
								{/* SHIELD: one rules engine — the events behind the hits, in each layer's own list (last day). */}
								<div className="flex flex-wrap gap-3 text-xs">
									{/* SHIELD: security drill-down — only this rule's events: Edge by its condition (?srule=), RASP by the id it reports (?rule=). */}
									<Link href={ruleEdgeEventsHref(rule.id)} className="text-brand-secondary underline-offset-2 hover:underline">
										{m.SR_DRILL_EDGE_EVENTS}
									</Link>
									<Link href={ruleRaspEventsHref(rule, props.app)} className="text-brand-secondary underline-offset-2 hover:underline">
										{m.SR_DRILL_RASP_ATTACKS}
									</Link>
								</div>
							</div>
						) : (
							<p className="text-xs text-tertiary">{m.SR_COMPILE_AFTER_SAVE}</p>
						)}
					</td>
				</tr>
			) : null}
		</>
	);
}

/**
 * SHIELD: Edge firewall rules — the built-in "decoy or fake route hit → block
 * the source" rule: always on, locked (no toggle, move, edit or delete), and
 * opened to its explanation and the honeypot settings and hits.
 */
function DecoySystemRow() {
	const m = getMessage();
	const [open, setOpen] = useState(false);
	return (
		<>
			<tr id={`rule-row-${DECOY_SYSTEM_RULE_ID}`} className="border-t border-border-secondary bg-bg-secondary/40">
				<td className={TD}>
					<Lock className="size-4 text-tertiary" aria-label={m.SR_SYSTEM_LOCKED} />
				</td>
				<td className={TD}>
					<button className="flex items-start gap-1 text-left font-medium text-text-primary" onClick={() => setOpen(!open)} aria-expanded={open}>
						{open ? <ChevronDown className="mt-0.5 size-4 shrink-0" /> : <ChevronRight className="mt-0.5 size-4 shrink-0" />}
						{m.SR_SYSTEM_DECOY_NAME}
					</button>
				</td>
				<td className={`${TD} text-xs`}>{m.SR_SYSTEM_DECOY_WHEN}</td>
				<td className={`${TD} text-xs text-tertiary`}>{m.SR_TRIGGER_EVERY_TIME}</td>
				<td className={`${TD} text-xs`}>{m.SR_SYSTEM_DECOY_SOURCE}</td>
				<td className={`${TD} text-xs text-tertiary`}>{m.SR_SYSTEM_DECOY_TARGET}</td>
				<td className={TD}>
					<Badge size="sm" color={ACTION_COLOR.block}>
						{m.SR_ACTION_LABELS.block}
					</Badge>
				</td>
				<td className={`${TD} text-xs whitespace-nowrap`}>{m.SR_FOR_PERMANENT}</td>
				<td className={`${TD} text-xs`}>{m.RESPONSE_MODE_LABELS.enforce}</td>
				<td className={TD}>
					<LayerBadges layers={["edge"]} />
				</td>
				<td className={TD}>
					<Badge size="sm" color="gray">
						{m.SR_SYSTEM_RULE}
					</Badge>
				</td>
				<td className={`${TD} text-xs`}>{m.SR_SYSTEM_ALWAYS_ON}</td>
				<td className={`${TD} text-xs`}>—</td>
				<td className={`${TD} text-xs`}>—</td>
				<td className={TD} />
			</tr>
			{open ? (
				<tr className="border-t border-border-secondary bg-bg-secondary/40">
					<td />
					<td colSpan={14} className="px-3 py-3">
						<p className="text-sm text-text-secondary">{m.SR_SYSTEM_DECOY_EXPLAIN}</p>
						<p className="mt-1 text-xs text-tertiary">{m.SR_SYSTEM_LOCKED}</p>
						<Link href={settingsHref("honeypots")} className="mt-2 inline-block text-xs text-brand-secondary underline-offset-2 hover:underline">
							{m.SR_SYSTEM_DECOY_SETTINGS}
						</Link>
					</td>
				</tr>
			) : null}
		</>
	);
}

/** SHIELD: the row's status, and each missing layer said plainly ("Needs Edge …"). */
function RowStatusCell({ status }: { status: RuleStatus | null }) {
	const m = getMessage();
	if (!status) return <span className="text-xs text-tertiary">{m.SR_NOT_SAVED}</span>;
	return (
		<div className="flex flex-col items-start gap-1">
			<Badge size="sm" color={ROW_STATUS_COLOR[status.status]}>
				{m.SR_ROW_STATUS_LABELS[status.status]}
			</Badge>
			{status.needs.map((l) => (
				<span key={l} className="text-xs text-error-primary">
					{m.SR_NEEDS[l]}
				</span>
			))}
		</div>
	);
}

function EvaluatedOrder({ view }: { view: RulesView }) {
	const m = getMessage();
	const names = new Map(view.set.rules.map((r) => [r.id, r.name]));
	const edge = view.order.filter((o) => o.layer === "edge");
	const rasp = view.order.filter((o) => o.layer === "rasp");
	if (!edge.length && !rasp.length) return null;
	return (
		<section className="grid grid-cols-1 gap-4 rounded-xl p-4 ring-1 ring-border-secondary md:grid-cols-2" aria-label={m.SR_ORDER_TITLE}>
			<div className="md:col-span-2">
				<h3 className="text-sm font-semibold text-text-primary">{m.SR_ORDER_TITLE}</h3>
				<p className="text-xs text-tertiary">{m.SR_ORDER_HINT}</p>
			</div>
			{[
				{ label: m.SR_LAYER_LABELS.edge, list: edge },
				{ label: m.SR_LAYER_LABELS.rasp, list: rasp },
			].map((col) => (
				<ol key={col.label} className="flex flex-col gap-1 text-sm">
					<li className="text-xs font-medium text-tertiary">{col.label}</li>
					{col.list.map((o) => (
						<li key={`${o.layer}-${o.ruleId}`} className="flex gap-2 text-text-secondary">
							<span className="font-mono text-tertiary">{o.position}.</span>
							<span>{names.get(o.ruleId)}</span>
							<span className="text-xs text-tertiary">{m.SR_PHASE_LABELS[o.phase] ?? o.phase}</span>
						</li>
					))}
				</ol>
			))}
		</section>
	);
}

function ManagedGroupsPanel({ view, groups, canEdit, onChange }: { view: RulesView; groups: ManagedGroups; canEdit: boolean; onChange: (g: ManagedGroups) => void }) {
	const m = getMessage();
	const tri = (v: boolean | null) => (v === null ? "inherit" : v ? "on" : "off");
	const fromTri = (v: string) => (v === "inherit" ? null : v === "on");
	const disabled = view.set.rules.filter((r) => r.threat.kind === "managed_rule").length;
	return (
		<div className="flex flex-col gap-4">
			<p className="text-sm text-tertiary">{m.SR_GROUPS_HINT}</p>
			<div className="overflow-x-auto rounded-xl ring-1 ring-border-secondary">
				<table className="w-full">
					<thead className="bg-bg-secondary">
						<tr>
							<th className={TH}>{m.SR_GROUP}</th>
							<th className={TH}>{m.SR_GROUP_IN_SETTINGS}</th>
							<th className={TH}>{m.SR_GROUP_HERE}</th>
						</tr>
					</thead>
					<tbody>
						<tr className="border-t border-border-secondary">
							<td className={TD}>
								<p className="font-medium text-text-primary">{m.SR_GROUP_CRS}</p>
								<p className="text-xs text-tertiary">{m.SR_GROUP_CRS_HINT(disabled)}</p>
							</td>
							<td className={TD}>{view.edge.defaults.mode ? m.SR_WAF_MODE_LABELS[view.edge.defaults.mode] : m.SR_EDGE_LOCAL}</td>
							<td className={TD}>{m.SR_GROUP_CRS_HERE}</td>
						</tr>
						{view.packs.map((p) => (
							<tr key={p.id} className="border-t border-border-secondary">
								<td className={TD}>
									<p className="font-medium text-text-primary">{m.SR_PACK_LABEL(p.id)}</p>
									<p className="text-xs text-tertiary">{p.cve || m.SR_PACK_NO_CVE}</p>
								</td>
								<td className={TD}>{p.inSettings ? m.SR_FILTER_ON : m.SR_FILTER_OFF}</td>
								<td className={TD}>
									<select
										aria-label={m.SR_PACK_LABEL(p.id)}
										className={SELECT}
										disabled={!canEdit}
										value={tri(groups.packs[p.id] ?? null)}
										onChange={(e) => {
											const packs = { ...groups.packs };
											const v = fromTri(e.target.value);
											if (v === null) delete packs[p.id];
											else packs[p.id] = v;
											onChange({ ...groups, packs });
										}}
									>
										<option value="inherit">{m.SR_GROUP_INHERIT}</option>
										<option value="on">{m.SR_FILTER_ON}</option>
										<option value="off">{m.SR_FILTER_OFF}</option>
									</select>
								</td>
							</tr>
						))}
						<tr className="border-t border-border-secondary">
							<td className={TD}>
								<p className="font-medium text-text-primary">{m.SR_GROUP_CRAWLERS}</p>
								<p className="text-xs text-tertiary">{m.SR_GROUP_CRAWLERS_HINT}</p>
							</td>
							<td className={TD}>{view.crawlerVerify.inSettings === null ? m.SR_EDGE_LOCAL : view.crawlerVerify.inSettings ? m.SR_FILTER_ON : m.SR_FILTER_OFF}</td>
							<td className={TD}>
								<select aria-label={m.SR_GROUP_CRAWLERS} className={SELECT} disabled={!canEdit} value={tri(groups.crawlerVerify)} onChange={(e) => onChange({ ...groups, crawlerVerify: fromTri(e.target.value) })}>
									<option value="inherit">{m.SR_GROUP_INHERIT}</option>
									<option value="on">{m.SR_FILTER_ON}</option>
									<option value="off">{m.SR_FILTER_OFF}</option>
								</select>
							</td>
						</tr>
						<tr className="border-t border-border-secondary">
							<td className={TD}>
								<p className="font-medium text-text-primary">{m.SR_GROUP_AI}</p>
								<p className="text-xs text-tertiary">{m.SR_GROUP_AI_HINT}</p>
							</td>
							<td className={TD}>—</td>
							<td className={TD}>{m.SR_GROUP_AI_HERE}</td>
						</tr>
					</tbody>
				</table>
			</div>
		</div>
	);
}
