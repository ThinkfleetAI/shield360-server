"use client";

// SHIELD: security rules engine — the add/edit side panel: a structured
// condition builder (threat, source, target, action, where enforced), and
// "Test against the last 24 hours" before the rule joins the draft. Raw rules
// (a RASP expression, an Edge list: the imported custom rules) show what they
// hold and are edited as an expression or as text. The routes check
// everything again; this only builds and shows.

import { useEffect, useMemo, useState } from "react";
import { triangleCoverage } from "@/lib/security/rules/triangle";
import Link from "next/link";
import { FlaskConical } from "lucide-react";
import { SlideoutMenu } from "@/components/application/slideout-menus/slideout-menu";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Toggle } from "@/components/base/toggle/toggle";
import getMessage from "@/constants/messages";
import { challengePathsFromText, challengePathsToText, geoRulesFromText, geoRulesToText } from "@/lib/platform/edge/waf-settings";
import {
	ACTION_TYPES,
	ENFORCED_AT,
	NETWORK_PROTOCOLS,
	SOURCE_KINDS,
	CLIENT_TYPES,
	type ClientType,
	CRAWLER_VERIFICATIONS,
	type CrawlerVerification,
	STRUCTURED_THREAT_KINDS,
	actionsFor,
	isThresholdRule,
	parseRule,
	randomRuleId,
	type ActionType,
	type AttackCategory,
	type EdgeEntry,
	type EnforcedAt,
	type NetworkProtocol,
	type SecurityRule,
	type SecurityRuleSet,
	type SourceKind,
	type ThreatKind,
} from "@/lib/security/rules/model";
import type { TestView } from "@/lib/security/rules/view";
import { traceLogsHref } from "@/lib/platform/logs/links";
// SHIELD: crawler rules — Edge's crawler categories and the crawlers it names.
import { CRAWLER_CATEGORIES, CRAWLERS, type CrawlerCategory } from "@/lib/security/crawlers/catalog";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
import CategoryPicker from "./category-picker";
// SHIELD: one rules engine — a triggered rule's fields.
import ThresholdFields, { thresholdBody, thresholdFormOf, type ThresholdForm } from "./threshold-fields";
// SHIELD: Edge firewall rules — an Edge firewall rule's fields.
import EdgeFirewallFields, { fwFormOf, fwThreatOf, type FwForm } from "./edge-firewall-fields";
import { api, noteText } from "./rule-text";

const SELECT = "h-9 w-full rounded-lg bg-bg-primary px-3 text-sm text-text-primary ring-1 ring-border-primary outline-hidden focus:ring-2 focus:ring-brand";
const AREA = "w-full rounded-lg bg-bg-primary px-3 py-2 font-mono text-xs text-text-primary ring-1 ring-border-primary outline-hidden focus:ring-2 focus:ring-brand";
const LABEL = "text-sm font-medium text-text-secondary";
const HINT = "text-xs text-tertiary";
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

type Form = {
	id: string;
	name: string;
	enabled: boolean;
	threat: ThreatKind;
	category: AttackCategory;
	ruleId: string;
	rps: string;
	burst: string;
	// SHIELD: network layer — a port rule's protocol and ports.
	protocol: NetworkProtocol;
	fromPort: string;
	toPort: string;
	source: SourceKind;
	// SHIELD: client type — the client types a rule is about.
	clientTypes: ClientType[];
	// SHIELD: crawler rules — categories, verification and crawler names (space separated).
	crawlerCategories: CrawlerCategory[];
	crawlerVerification: CrawlerVerification[];
	crawlerNames: string;
	cidrs: string;
	countries: string;
	asns: string;
	except: boolean;
	apps: string[];
	paths: string;
	methods: string[];
	action: ActionType;
	enforcedAt: EnforcedAt;
	note: string;
	expression: string;
	raspId: string | null;
	/** An imported expression is shown as it is until the person chooses to edit it. */
	editExpression: boolean;
	edgeEntry: EdgeEntry | null;
	edgeText: string;
	// SHIELD: identity-aware access — who is signed in (source) and require sign-in (action).
	idProviders: string[];
	idSignedIn: boolean;
	idUsers: string;
	idGroups: string;
	idDomains: string;
	siProviders: string[];
	siUsers: string;
	siGroups: string;
	siDomains: string;
	siSession: string;
	siReauthPaths: string;
	siReauthMinutes: string;
	siFailOpen: boolean;
};

type ProviderOption = { slug: string; name: string; enabled: boolean };

/** An Edge list as the text people edit (the WAF settings' own formats). */
function edgeTextOf(e: EdgeEntry): string {
	switch (e.type) {
		case "access":
			return e.cidrs.join("\n");
		case "geo":
			return geoRulesToText(e.rules);
		case "exclusions":
			return JSON.stringify(e.exclusions, null, 2);
		case "challenge_paths":
			return challengePathsToText(e.paths);
	}
}

/** The text back to the list, or the part that is not valid. */
function edgeEntryOf(e: EdgeEntry, text: string): EdgeEntry | { invalid: string } {
	switch (e.type) {
		case "access":
			return { ...e, cidrs: words(text) };
		case "geo": {
			const parsed = geoRulesFromText(text);
			return "invalid" in parsed ? parsed : { type: "geo", rules: parsed.rules ?? [] };
		}
		case "exclusions":
			try {
				const list = JSON.parse(text) as unknown;
				return Array.isArray(list) ? { type: "exclusions", exclusions: list as Extract<EdgeEntry, { type: "exclusions" }>["exclusions"] } : { invalid: text.slice(0, 40) };
			} catch {
				return { invalid: text.slice(0, 40) };
			}
		case "challenge_paths": {
			const parsed = challengePathsFromText(text);
			return "invalid" in parsed ? parsed : { type: "challenge_paths", paths: parsed.paths };
		}
	}
}

const words = (text: string) => text.split(/[\s,]+/).map((w) => w.trim()).filter(Boolean);

function formOf(rule: SecurityRule | null, app: string | null): Form {
	const t = rule?.threat;
	const s = rule?.source;
	const si = rule?.action.signIn;
	return {
		id: rule?.id ?? randomRuleId(),
		name: rule?.name ?? "",
		enabled: rule?.enabled ?? true,
		threat: t?.kind ?? "attack",
		category: t?.kind === "attack" ? t.category : "sql_injection",
		ruleId: t?.kind === "managed_rule" ? String(t.ruleId) : "",
		rps: t?.kind === "rate" ? String(t.requestsPerSecond) : "20",
		protocol: t?.kind === "port" ? t.protocol : "tcp",
		fromPort: t?.kind === "port" ? String(t.fromPort) : "22",
		toPort: t?.kind === "port" && t.toPort !== t.fromPort ? String(t.toPort) : "",
		burst: t?.kind === "rate" ? String(t.burst) : "40",
		source: s?.kind ?? "any",
		clientTypes: s?.kind === "client_type" ? s.clientTypes : ["suspected_ai_agent"],
		crawlerCategories: s?.kind === "crawler" ? s.categories : ["ai_training_crawler"],
		crawlerVerification: s?.kind === "crawler" ? s.verification : [],
		crawlerNames: s?.kind === "crawler" ? s.names.join(" ") : "",
		cidrs: s?.kind === "cidr" ? s.cidrs.join("\n") : "",
		countries: s?.kind === "geo" ? s.countries.join(" ") : "",
		asns: s?.kind === "geo" ? s.asns.map((a) => `AS${a}`).join(" ") : "",
		except: s?.kind === "geo" ? s.except : false,
		apps: rule?.target.apps ?? (app ? [app] : []),
		paths: rule?.target.paths.join("\n") ?? "",
		methods: rule?.target.methods ?? [],
		action: rule?.action.type ?? "block",
		enforcedAt: rule?.enforcedAt ?? "auto",
		note: rule?.note ?? "",
		expression: t?.kind === "rasp_expression" ? t.expression : "",
		raspId: t?.kind === "rasp_expression" ? t.raspId : null,
		editExpression: !(t?.kind === "rasp_expression" && t.raspId),
		edgeEntry: t?.kind === "edge_entry" ? t.entry : null,
		edgeText: t?.kind === "edge_entry" ? edgeTextOf(t.entry) : "",
		idProviders: s?.kind === "identity" ? s.providers : [],
		idSignedIn: s?.kind === "identity" ? s.signedIn : true,
		idUsers: s?.kind === "identity" ? s.users.join("\n") : "",
		idGroups: s?.kind === "identity" ? s.groups.join("\n") : "",
		idDomains: s?.kind === "identity" ? s.emailDomains.join(" ") : "",
		siProviders: si?.providers ?? [],
		siUsers: si?.users.join("\n") ?? "",
		siGroups: si?.groups.join("\n") ?? "",
		siDomains: si?.emailDomains.join(" ") ?? "",
		siSession: String(si?.sessionMinutes ?? 60),
		siReauthPaths: si?.reauthPaths.join("\n") ?? "",
		siReauthMinutes: String(si?.reauthMinutes ?? 10),
		siFailOpen: si?.failOpen ?? false,
	};
}

const lines = (text: string) => text.split(/[\n,]+/).map((w) => w.trim()).filter(Boolean);

function ruleOf(f: Form, fw?: FwForm): ReturnType<typeof parseRule> | { ok: false; invalid: string } {
	// SHIELD: Edge firewall rules — addresses (source) and the packet fields; no apps, paths or methods, placed by the engine.
	if (f.threat === "edge_firewall" && fw) {
		return parseRule({
			id: f.id,
			name: f.name,
			enabled: f.enabled,
			threat: fwThreatOf(fw, f.action),
			source: f.source === "cidr" ? { kind: "cidr", cidrs: words(f.cidrs) } : { kind: "any" },
			target: {},
			action: { type: f.action },
			enforcedAt: "auto",
			note: f.note,
		});
	}
	if (f.threat === "rasp_expression" || f.threat === "edge_entry") {
		let threat: unknown = { kind: "rasp_expression", expression: f.expression, raspId: f.raspId };
		if (f.threat === "edge_entry") {
			const entry = f.edgeEntry ? edgeEntryOf(f.edgeEntry, f.edgeText) : null;
			if (!entry) return { ok: false, problem: "edge_entry" };
			if ("invalid" in entry) return { ok: false, invalid: entry.invalid };
			threat = { kind: "edge_entry", entry };
		}
		return parseRule({
			id: f.id,
			name: f.name,
			enabled: f.enabled,
			threat,
			target: { apps: f.threat === "rasp_expression" ? f.apps : [] },
			action: { type: f.action },
			enforcedAt: f.threat === "rasp_expression" ? "rasp" : "edge",
			note: f.note,
		});
	}
	const threat =
		f.threat === "attack"
			? { kind: "attack", category: f.category }
			: f.threat === "managed_rule"
				? { kind: "managed_rule", ruleId: Number(f.ruleId) }
				: f.threat === "rate"
					? { kind: "rate", requestsPerSecond: Number(f.rps), burst: Number(f.burst || 0) }
					: f.threat === "bot"
						? { kind: "bot", botClass: "fake_crawler" }
						: f.threat === "port"
							? { kind: "port", protocol: f.protocol, fromPort: Number(f.fromPort), toPort: Number(f.toPort || f.fromPort) }
							: { kind: f.threat };
	const source =
		f.action === "require_sign_in"
			? { kind: "any" }
			: f.source === "cidr"
				? { kind: "cidr", cidrs: words(f.cidrs) }
				: f.source === "geo"
					? { kind: "geo", countries: words(f.countries).filter((w) => !/^AS/i.test(w)), asns: [...words(f.asns), ...words(f.countries)].filter((w) => /^AS\d+$/i.test(w)).map((w) => Number(w.slice(2))), except: f.except }
					: f.source === "client_type"
						? { kind: "client_type", clientTypes: f.clientTypes }
						: f.source === "crawler"
						? { kind: "crawler", categories: f.crawlerCategories, verification: f.crawlerVerification, names: words(f.crawlerNames).map((w) => w.toLowerCase()) }
						: f.source === "identity"
						? { kind: "identity", providers: f.idProviders, signedIn: f.idSignedIn, users: f.idSignedIn ? lines(f.idUsers) : [], groups: f.idSignedIn ? lines(f.idGroups) : [], emailDomains: f.idSignedIn ? words(f.idDomains) : [] }
						: { kind: f.source };
	const action =
		f.action === "require_sign_in"
			? {
					type: f.action,
					signIn: {
						providers: f.siProviders,
						users: lines(f.siUsers),
						groups: lines(f.siGroups),
						emailDomains: words(f.siDomains),
						sessionMinutes: Number(f.siSession),
						reauthPaths: f.siReauthPaths.split("\n").map((p) => p.trim()).filter(Boolean),
						reauthMinutes: Number(f.siReauthMinutes),
						failOpen: f.siFailOpen,
					},
				}
			: { type: f.action };
	return parseRule({
		id: f.id,
		name: f.name,
		enabled: f.enabled,
		threat,
		source,
		// SHIELD: network layer — a port rule has no apps, paths or methods, and is placed by the engine (auto).
		target: f.threat === "port" ? {} : { apps: f.apps, paths: f.paths.split("\n").map((p) => p.trim()).filter(Boolean), methods: f.methods },
		action,
		enforcedAt: f.threat === "port" ? "auto" : f.enforcedAt,
		note: f.note,
	});
}

const STATUS_COLOR = { enforced: "success", report_only: "warning", not_enforced: "error", not_applicable: "gray" } as const;

export default function RuleEditor({
	rule,
	app,
	apps,
	draft,
	insertAt,
	onClose,
	onApply,
	canEveryTime = true,
	canThreshold = true,
	startTriggered = false,
	edgeFirewall,
}: {
	rule: SecurityRule | null;
	app: string | null;
	apps: string[];
	draft: SecurityRuleSet;
	insertAt: number;
	onClose: () => void;
	/** extra: rules to place right below this one (the "allow mine, block the rest" pair). */
	onApply: (rule: SecurityRule, extra?: SecurityRule[]) => void;
	/** SHIELD: one rules engine — which kinds the person may write (both manage permissions / Edge manage), and a new rule's starting kind. */
	canEveryTime?: boolean;
	canThreshold?: boolean;
	startTriggered?: boolean;
	/** SHIELD: Edge firewall rules — the IP sets and Edge instances an Edge firewall rule may name. */
	edgeFirewall?: { ipSets: string[] | null; instances: { id: string; name: string }[] };
}) {
	const m = getMessage();
	// SHIELD: security drill-down — each test sample opens its request's logs (Security's copy).
	const inWorkspace = useWorkspaceHref();
	const [f, setF] = useState<Form>(() => formOf(rule, app));
	// SHIELD: one rules engine — every time, or when it happens N times within a window (a triggered rule).
	const [triggerKind, setTriggerKind] = useState<"every_time" | "threshold">(() => (rule ? (isThresholdRule(rule) ? "threshold" : "every_time") : (startTriggered && canThreshold) || !canEveryTime ? "threshold" : "every_time"));
	const [thr, setThr] = useState<ThresholdForm>(() => thresholdFormOf(rule));
	const [fw, setFwState] = useState<FwForm>(() => fwFormOf(rule, draft));
	const triggered = triggerKind === "threshold";
	const kindAllowed = triggered ? canThreshold : canEveryTime;
	const [error, setError] = useState<string | null>(null);
	const [testing, setTesting] = useState(false);
	const [test, setTest] = useState<TestView | null>(null);
	const set = <K extends keyof Form>(k: K, v: Form[K]) => {
		setF((x) => ({ ...x, [k]: v }));
		setTest(null);
	};
	const threatForActions = useMemo(() => (f.threat === "edge_entry" && f.edgeEntry ? { kind: "edge_entry", entry: f.edgeEntry } : { kind: f.threat }) as Parameters<typeof actionsFor>[0], [f.threat, f.edgeEntry]);
	// SHIELD: identity-aware access — who is signed in can only allow or block.
	const allowed = actionsFor(threatForActions).filter((a) => f.source !== "identity" || a === "allow" || a === "block");
	const action = allowed.includes(f.action) ? f.action : allowed[0];
	const signInAction = action === "require_sign_in";
	const identitySource = !signInAction && f.source === "identity";
	const [providers, setProviders] = useState<ProviderOption[] | null>(null);
	useEffect(() => {
		let live = true;
		api<{ providers: ProviderOption[] }>("GET", "/api/security/identity-providers").then((res) => {
			if (live) setProviders(res.ok && Array.isArray(res.data?.providers) ? res.data.providers : []);
		});
		return () => {
			live = false;
		};
	}, []);
	const raw = f.threat === "rasp_expression" || f.threat === "edge_entry";
	const threatKinds: ThreatKind[] = [...STRUCTURED_THREAT_KINDS, "edge_firewall", "rasp_expression", ...(f.threat === "edge_entry" ? (["edge_entry"] as const) : [])];
	const firewall = f.threat === "edge_firewall";
	const setFw = (next: FwForm) => {
		setFwState(next);
		setTest(null);
	};
	const built = () => {
		if (triggered) {
			// SHIELD: threshold scope — it may count only some apps and first path segments.
			const target = { apps: f.apps, paths: f.paths.split("\n").map((p) => p.trim()).filter(Boolean) };
			const parsedT = parseRule({ id: rule?.id ?? f.id, name: f.name.trim() || m.SR_UNTITLED, enabled: f.enabled, note: f.note, ...thresholdBody(thr), target });
			if (!parsedT.ok) {
				setError(m.SR_PROBLEMS[parsedT.problem] ?? parsedT.problem);
				return null;
			}
			setError(null);
			return parsedT.rule;
		}
		const parsed = ruleOf({ ...f, action, enforcedAt: (signInAction || identitySource) && f.enforcedAt === "rasp" ? "auto" : f.enforcedAt, name: f.name.trim() || m.SR_UNTITLED }, fw);
		if (!parsed.ok) {
			setError("invalid" in parsed ? m.SR_EDGE_ENTRY_INVALID(parsed.invalid) : (m.SR_PROBLEMS[parsed.problem] ?? parsed.problem));
			return null;
		}
		setError(null);
		return parsed.rule;
	};
	const withRule = (r: SecurityRule): SecurityRuleSet => {
		const rules = draft.rules.filter((x) => x.id !== r.id);
		const at = rule ? draft.rules.findIndex((x) => x.id === r.id) : insertAt;
		rules.splice(at < 0 ? rules.length : at, 0, r);
		return { ...draft, rules };
	};
	const runTest = async () => {
		const r = built();
		if (!r) return;
		setTesting(true);
		const res = await api<TestView>("POST", "/api/security/rules/test", { ...withRule(r), ruleId: r.id });
		setTesting(false);
		if (res.ok) setTest(res.data);
		else setError(res.err);
	};
	// SHIELD: security-group presets — the common cases in one click; the pair adds a block for everyone else below.
	const [pair, setPair] = useState(false);
	const pairOn = pair && !rule && f.source === "cidr" && action === "allow";
	const presetsShown = !rule && (f.threat === "attack" || f.threat === "any_attack" || f.threat === "any_request");
	const preset = (p: "block_anywhere" | "block_ranges" | "allow_mine_block_rest") => {
		setF((x) => ({ ...x, source: p === "block_anywhere" ? "any" : "cidr", action: p === "allow_mine_block_rest" ? "allow" : "block", enforcedAt: "auto" }));
		setPair(p === "allow_mine_block_rest");
		setTest(null);
	};
	const apply = () => {
		if (!kindAllowed) return setError(triggered ? m.SR_THRESHOLD_NEEDS_EDGE_MANAGE : m.SR_EVERY_TIME_NEEDS_BOTH);
		const r = built();
		if (!r) return;
		if (!pairOn) return onApply(r);
		if (r.source.kind !== "cidr") return setError(m.SR_PAIR_NEEDS_RANGES);
		const below = parseRule({ ...r, id: randomRuleId(), name: m.SR_PAIR_BLOCK_NAME(r.name), source: { kind: "any" }, action: { type: "block" }, note: "", changedAt: null, changedByUserId: null });
		if (!below.ok) return setError(m.SR_PROBLEMS[below.problem] ?? below.problem);
		onApply(r, [below.rule]);
	};
	const toggleIn = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

	return (
		<SlideoutMenu isOpen isDismissable onOpenChange={(open) => (open ? undefined : onClose())} className="max-w-2xl" dialogClassName="gap-4" aria-label={rule ? m.SR_EDIT_RULE : m.SR_ADD_RULE}>
			<SlideoutMenu.Header onClose={onClose} closeLabel={m.SR_CLOSE} className="pr-12">
				<h2 className="text-lg font-semibold text-text-primary">{rule ? m.SR_EDIT_RULE : m.SR_ADD_RULE}</h2>
				<p className={HINT}>{m.SR_EDITOR_HINT}</p>
			</SlideoutMenu.Header>
			<SlideoutMenu.Content className="gap-5 pb-6">
				<div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_auto] md:items-end">
					<Input size="sm" label={m.SR_FIELD_NAME} value={f.name} onChange={(v) => set("name", v)} maxLength={120} />
					<Toggle size="sm" label={m.SR_FIELD_ENABLED} isSelected={f.enabled} onChange={(v) => set("enabled", v)} />
				</div>

				{/* SHIELD: one rules engine — the trigger: every time, or when it happens N times within a window. */}
				<fieldset className="flex flex-col gap-2">
					<legend className={LABEL}>{m.SR_FIELD_TRIGGER}</legend>
					<div className="grid grid-cols-1 gap-2 md:grid-cols-2">
						{(["every_time", "threshold"] as const).map((k) => {
							const allowedKind = k === "threshold" ? canThreshold : canEveryTime;
							// An existing rule keeps its kind: changing it is a new rule.
							const locked = !!rule && (k === "threshold") !== isThresholdRule(rule);
							return (
								<label key={k} className={`flex cursor-pointer items-start gap-2 rounded-lg p-3 ring-1 ${triggerKind === k ? "ring-2 ring-brand" : "ring-border-secondary"} ${!allowedKind || locked ? "cursor-not-allowed opacity-60" : ""}`}>
									<input type="radio" name="sr-trigger" className="mt-1" checked={triggerKind === k} disabled={!allowedKind || locked} onChange={() => setTriggerKind(k)} />
									<span className="flex flex-col">
										<span className="text-sm font-medium text-text-primary">{m.SR_TRIGGER_KIND_LABELS[k]}</span>
										<span className={HINT}>{!allowedKind ? (k === "threshold" ? m.SR_THRESHOLD_NEEDS_EDGE_MANAGE : m.SR_EVERY_TIME_NEEDS_BOTH) : m.SR_TRIGGER_KIND_HINTS[k]}</span>
									</span>
								</label>
							);
						})}
					</div>
				</fieldset>

				{triggered ? <ThresholdFields value={thr} onChange={setThr} /> : null}
				{triggered ? null : (
				<>

				<fieldset className="flex flex-col gap-2">
					<legend className={LABEL}>{m.SR_FIELD_THREAT}</legend>
					<select aria-label={m.SR_FIELD_THREAT} className={SELECT} value={f.threat} disabled={f.threat === "edge_entry"} onChange={(e) => set("threat", e.target.value as ThreatKind)}>
						{threatKinds.map((k) => (
							<option key={k} value={k}>
								{m.SR_THREAT_KIND_LABELS[k]}
							</option>
						))}
					</select>
					{f.threat === "attack" ? (
						// SHIELD: RASP checks in the rules engine — grouped by layer, with where each works.
						<CategoryPicker value={f.category} onChange={(c) => set("category", c)} className={SELECT} />
					) : null}
					{f.threat === "managed_rule" ? <Input size="sm" label={m.SR_FIELD_CRS_ID} hint={m.SR_FIELD_CRS_ID_HINT} value={f.ruleId} onChange={(v) => set("ruleId", v.replace(/\D/g, ""))} maxLength={6} /> : null}
					{f.threat === "port" ? (
						<div className="flex flex-col gap-2">
							<div className="grid grid-cols-3 gap-3">
								<label className="flex flex-col gap-1">
									<span className={HINT}>{m.SR_FIELD_PROTOCOL}</span>
									<select aria-label={m.SR_FIELD_PROTOCOL} className={SELECT} value={f.protocol} onChange={(e) => set("protocol", e.target.value as NetworkProtocol)}>
										{NETWORK_PROTOCOLS.map((p) => (
											<option key={p} value={p}>
												{p.toUpperCase()}
											</option>
										))}
									</select>
								</label>
								<Input size="sm" label={m.SR_FIELD_FROM_PORT} value={f.fromPort} onChange={(v) => set("fromPort", v.replace(/\D/g, ""))} maxLength={5} />
								<Input size="sm" label={m.SR_FIELD_TO_PORT} hint={m.SR_FIELD_TO_PORT_HINT} value={f.toPort} onChange={(v) => set("toPort", v.replace(/\D/g, ""))} maxLength={5} />
							</div>
							<p className={HINT}>{m.SR_PORT_HINT}</p>
						</div>
					) : null}
					{firewall ? <EdgeFirewallFields value={fw} onChange={setFw} action={action} ipSets={edgeFirewall?.ipSets ?? null} instances={edgeFirewall?.instances ?? []} /> : null}
					{f.threat === "rate" ? (
						<div className="grid grid-cols-2 gap-3">
							<Input size="sm" label={m.SR_FIELD_RPS} value={f.rps} onChange={(v) => set("rps", v)} />
							<Input size="sm" label={m.SR_FIELD_BURST} value={f.burst} onChange={(v) => set("burst", v)} />
						</div>
					) : null}
					{f.threat === "bot" ? <p className={HINT}>{m.SR_BOT_HINT}</p> : null}
					{f.threat === "rasp_expression" ? (
						<div className="flex flex-col gap-1">
							{f.raspId ? <p className={HINT}>{m.SR_RAW_HINT_RASP}</p> : null}
							{f.editExpression ? (
								<label className="flex flex-col gap-1">
									<span className={HINT}>{m.SR_FIELD_EXPRESSION_HINT}</span>
									<textarea aria-label={m.SR_FIELD_EXPRESSION} className={AREA} rows={4} value={f.expression} onChange={(e) => set("expression", e.target.value)} />
								</label>
							) : (
								<div className="flex flex-col items-start gap-2">
									<pre aria-label={m.SR_FIELD_EXPRESSION} className={`${AREA} whitespace-pre-wrap break-all`}>
										{f.expression}
									</pre>
									<Button size="xs" color="secondary" onPress={() => set("editExpression", true)}>
										{m.SR_EDIT_AS_EXPRESSION}
									</Button>
								</div>
							)}
						</div>
					) : null}
					{f.threat === "edge_entry" && f.edgeEntry ? (
						<label className="flex flex-col gap-1">
							<span className={HINT}>{m.SR_RAW_HINT_EDGE}</span>
							<span className={HINT}>{m.SR_EDGE_ENTRY_HINTS[f.edgeEntry.type]}</span>
							<textarea aria-label={m.SR_FIELD_EDGE_ENTRY} className={AREA} rows={8} value={f.edgeText} onChange={(e) => set("edgeText", e.target.value)} />
						</label>
					) : null}
				</fieldset>

				{presetsShown ? (
					<div className="flex flex-col gap-1.5" role="group" aria-label={m.SR_PRESETS}>
						<span className={LABEL}>{m.SR_PRESETS}</span>
						<div className="flex flex-wrap gap-2">
							{(["block_anywhere", "block_ranges", "allow_mine_block_rest"] as const).map((p) => {
								const on = p === "allow_mine_block_rest" ? pairOn : !pairOn && action === "block" && f.source === (p === "block_anywhere" ? "any" : "cidr");
								return (
									<Button key={p} size="xs" color={on ? "primary" : "secondary"} onPress={() => preset(p)}>
										{m.SR_PRESET_LABELS[p]}
									</Button>
								);
							})}
						</div>
						<p className={HINT}>{pairOn ? m.SR_PRESET_HINTS.allow_mine_block_rest : action === "block" && f.source === "any" ? m.SR_PRESET_HINTS.block_anywhere : action === "block" && f.source === "cidr" ? m.SR_PRESET_HINTS.block_ranges : ""}</p>
						{pairOn ? <p className="text-xs text-text-secondary">{m.SR_PAIR_NOTE}</p> : null}
					</div>
				) : null}

				{raw ? null : (
				<fieldset className="flex flex-col gap-2">
					<legend className={LABEL}>{m.SR_FIELD_SOURCE}</legend>
					<select aria-label={m.SR_FIELD_SOURCE} className={SELECT} value={signInAction ? "any" : f.source} disabled={signInAction} onChange={(e) => set("source", e.target.value as SourceKind)}>
						{SOURCE_KINDS.filter((k) => ((f.threat !== "port" && !firewall) || k === "any" || k === "cidr") && (k !== "client_type" || ["any_request", "rate", "attack", "any_attack"].includes(f.threat)) && (k !== "crawler" || f.threat === "any_request")).map((k) => (
							<option key={k} value={k}>
								{m.SR_SOURCE_KIND_LABELS[k]}
							</option>
						))}
					</select>
					{firewall ? <p className={HINT}>{m.SR_FW_SOURCE_HINT(fw.direction)}</p> : null}
					{f.source === "cidr" ? (
						<label className="flex flex-col gap-1">
							<span className={HINT}>{m.SR_FIELD_CIDRS_HINT}</span>
							<textarea aria-label={m.SR_FIELD_CIDRS} className={AREA} rows={4} value={f.cidrs} onChange={(e) => set("cidrs", e.target.value)} />
						</label>
					) : null}
					{f.source === "geo" ? (
						<div className="flex flex-col gap-2">
							<Input size="sm" label={m.SR_FIELD_COUNTRIES} hint={m.SR_FIELD_COUNTRIES_HINT} value={f.countries} onChange={(v) => set("countries", v)} />
							<Input size="sm" label={m.SR_FIELD_ASNS} value={f.asns} onChange={(v) => set("asns", v)} />
							<Toggle size="sm" label={m.SR_FIELD_EXCEPT} isSelected={f.except} onChange={(v) => set("except", v)} />
						</div>
					) : null}
					{f.source === "our_people" ? <p className={HINT}>{m.SR_OUR_PEOPLE_HINT}</p> : null}
					{/* SHIELD: client type — who the client is, as Defend classifies it. */}
					{f.source === "client_type" ? (
						<div className="flex flex-col gap-2">
							<div className="flex flex-wrap gap-2" role="group" aria-label={m.SR_CLIENT_TYPES}>
								{CLIENT_TYPES.map((c) => (
									<Button key={c} size="xs" color={f.clientTypes.includes(c) ? "primary" : "secondary"} onPress={() => set("clientTypes", toggleIn(f.clientTypes, c) as ClientType[])}>
										{m.SR_CLIENT_TYPE_LABELS[c]}
									</Button>
								))}
							</div>
							<p className={HINT}>{m.SR_CLIENT_TYPE_HINT}</p>
						</div>
					) : null}
					{/* SHIELD: crawler rules — what Edge's crawler verification found. */}
					{f.source === "crawler" ? (
						<div className="flex flex-col gap-2">
							<span className={HINT}>{m.SR_CRAWLER_CATEGORIES}</span>
							<div className="flex flex-wrap gap-2" role="group" aria-label={m.SR_CRAWLER_CATEGORIES}>
								{CRAWLER_CATEGORIES.map((c) => (
									<Button key={c} size="xs" color={f.crawlerCategories.includes(c) ? "primary" : "secondary"} onPress={() => set("crawlerCategories", toggleIn(f.crawlerCategories, c) as CrawlerCategory[])}>
										{m.CRAWL_CATEGORY_LABELS[c]}
									</Button>
								))}
							</div>
							<span className={HINT}>{m.SR_CRAWLER_VERIFICATION}</span>
							<div className="flex flex-wrap gap-2" role="group" aria-label={m.SR_CRAWLER_VERIFICATION}>
								{CRAWLER_VERIFICATIONS.map((v) => (
									<Button key={v} size="xs" color={f.crawlerVerification.includes(v) ? "primary" : "secondary"} onPress={() => set("crawlerVerification", toggleIn(f.crawlerVerification, v) as CrawlerVerification[])}>
										{m.SR_CRAWLER_VERIFICATION_LABELS[v]}
									</Button>
								))}
							</div>
							<Input size="sm" label={m.SR_CRAWLER_NAMES} hint={m.SR_CRAWLER_NAMES_HINT(Object.keys(CRAWLERS).slice(0, 6).join(", "))} value={f.crawlerNames} onChange={(v) => set("crawlerNames", v)} />
							<p className={HINT}>{m.SR_CRAWLER_HINT}</p>
						</div>
					) : null}
					{identitySource ? (
						<div className="flex flex-col gap-2">
							<Toggle size="sm" label={m.SR_IDENTITY_SIGNED_IN} hint={m.SR_IDENTITY_SIGNED_IN_HINT} isSelected={f.idSignedIn} onChange={(v) => set("idSignedIn", v)} />
							{f.idSignedIn ? (
								<>
									<ProviderPicker providers={providers} value={f.idProviders} onChange={(v) => set("idProviders", v)} hint={m.SR_IDENTITY_PROVIDERS_HINT} />
									<WhoFields users={f.idUsers} groups={f.idGroups} domains={f.idDomains} onChange={(k, v) => set(k === "users" ? "idUsers" : k === "groups" ? "idGroups" : "idDomains", v)} />
								</>
							) : null}
						</div>
					) : null}
				</fieldset>
				)}

				{f.threat === "edge_entry" || f.threat === "port" || firewall ? null : (
				<fieldset className="flex flex-col gap-2">
					<legend className={LABEL}>{m.SR_FIELD_TARGET}</legend>
					<div className="flex flex-wrap gap-2" role="group" aria-label={m.SR_FIELD_APPS}>
						<Button size="xs" color={f.apps.length ? "secondary" : "primary"} onPress={() => set("apps", [])}>
							{m.SR_ALL_APPS}
						</Button>
						{apps.map((a) => (
							<Button key={a} size="xs" color={f.apps.includes(a) ? "primary" : "secondary"} onPress={() => set("apps", toggleIn(f.apps, a))}>
								{a}
							</Button>
						))}
					</div>
					{raw ? null : (
						<>
							<label className="flex flex-col gap-1">
								<span className={HINT}>{triggered ? m.SR_THRESHOLD_PATHS_HINT : m.SR_FIELD_PATHS_HINT}</span>
								<textarea aria-label={m.SR_FIELD_PATHS} className={AREA} rows={2} value={f.paths} onChange={(e) => set("paths", e.target.value)} />
							</label>
							{triggered ? null : (
							<div className="flex flex-wrap gap-2" role="group" aria-label={m.SR_FIELD_METHODS}>
								{METHODS.map((x) => (
									<Button key={x} size="xs" color={f.methods.includes(x) ? "primary" : "secondary"} onPress={() => set("methods", toggleIn(f.methods, x))}>
										{x}
									</Button>
								))}
							</div>
							)}
						</>
					)}
				</fieldset>
				)}

				<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
					<label className="flex flex-col gap-1">
						<span className={LABEL}>{m.SR_FIELD_ACTION}</span>
						<select className={SELECT} value={action} onChange={(e) => set("action", e.target.value as ActionType)}>
							{ACTION_TYPES.filter((a) => allowed.includes(a)).map((a) => (
								<option key={a} value={a}>
									{m.SR_ACTION_LABELS[a]}
								</option>
							))}
						</select>
					</label>
					<label className="flex flex-col gap-1">
						<span className={LABEL}>{m.SR_FIELD_ENFORCED_AT}</span>
						<select className={SELECT} value={raw ? (f.threat === "rasp_expression" ? "rasp" : "edge") : f.threat === "port" || firewall ? "auto" : f.enforcedAt} disabled={raw || f.threat === "port" || firewall} onChange={(e) => set("enforcedAt", e.target.value as EnforcedAt)}>
							{ENFORCED_AT.filter((a) => !(signInAction || identitySource) || a !== "rasp").map((a) => (
								<option key={a} value={a}>
									{m.SR_ENFORCED_AT_LABELS[a]}
								</option>
							))}
						</select>
					</label>
				</div>
				{signInAction ? (
					<fieldset className="flex flex-col gap-3 rounded-xl p-4 ring-1 ring-border-secondary">
						<legend className={LABEL}>{m.SR_ACTION_LABELS.require_sign_in}</legend>
						<p className={HINT}>{m.SR_SIGN_IN_HINT}</p>
						<ProviderPicker providers={providers} value={f.siProviders} onChange={(v) => set("siProviders", v)} hint={m.SR_SIGN_IN_PROVIDERS_HINT} />
						<WhoFields users={f.siUsers} groups={f.siGroups} domains={f.siDomains} onChange={(k, v) => set(k === "users" ? "siUsers" : k === "groups" ? "siGroups" : "siDomains", v)} />
						<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
							<Input size="sm" type="number" label={m.SR_SIGN_IN_SESSION} value={f.siSession} onChange={(v) => set("siSession", v.replace(/\D/g, ""))} />
							<Input size="sm" type="number" label={m.SR_SIGN_IN_REAUTH_MINUTES} value={f.siReauthMinutes} onChange={(v) => set("siReauthMinutes", v.replace(/\D/g, ""))} />
						</div>
						<label className="flex flex-col gap-1">
							<span className={HINT}>{m.SR_SIGN_IN_REAUTH_PATHS_HINT}</span>
							<textarea aria-label={m.SR_SIGN_IN_REAUTH_PATHS} className={AREA} rows={2} value={f.siReauthPaths} onChange={(e) => set("siReauthPaths", e.target.value)} />
						</label>
						<Toggle size="sm" label={m.SR_SIGN_IN_FAIL_OPEN} hint={m.SR_SIGN_IN_FAIL_OPEN_HINT} isSelected={f.siFailOpen} onChange={(v) => set("siFailOpen", v)} />
					</fieldset>
				) : null}
				</>
				)}
				<Input size="sm" label={m.SR_FIELD_NOTE} hint={firewall && !triggered ? m.SR_FW_NOTE_HINT : undefined} value={f.note} onChange={(v) => set("note", v)} maxLength={200} />

				{/* SHIELD: Edge firewall rules — packets are not in the request history: nothing to test against. */}
				{firewall && !triggered ? <p className={HINT}>{m.SR_FW_NO_TEST}</p> : null}
				{triggered || firewall ? null : (
				<section className="flex flex-col gap-3 rounded-xl p-4 ring-1 ring-border-secondary" aria-live="polite">
					<div className="flex items-center justify-between gap-2">
						<h3 className="text-sm font-semibold text-text-primary">{m.SR_TEST_TITLE}</h3>
						<Button size="xs" color="secondary" iconLeading={FlaskConical} isLoading={testing} onPress={runTest}>
							{m.SR_TEST_RUN}
						</Button>
					</div>
					<p className={HINT}>{m.SR_TEST_HINT}</p>
					{test ? (
						<div className="flex flex-col gap-3 text-sm">
							{test.refusal ? (
								<p role="alert" className="text-error-primary">
									{m.SR_GUARDRAILS[test.refusal.reason as keyof typeof m.SR_GUARDRAILS] ?? test.refusal.reason}
								</p>
							) : null}
							<p className="text-text-secondary">
								{m.SR_TEST_COUNTS(test.edge, test.rasp, action)}
								{test.unavailable.length ? ` ${m.SR_TEST_UNAVAILABLE}` : ""}
							</p>
							{test.samples.length ? (
								<table className="w-full text-xs">
									<thead>
										<tr className="text-left text-tertiary">
											<th className="py-1 pr-2 font-medium">{m.SR_COL_TIME}</th>
											<th className="py-1 pr-2 font-medium">{m.SR_COL_REQUEST}</th>
											<th className="py-1 pr-2 font-medium">{m.SR_COL_CLIENT}</th>
											<th className="py-1 pr-2 font-medium">{m.SR_COL_APP}</th>
											<th className="py-1 font-medium">{m.SR_COL_RAW}</th>
										</tr>
									</thead>
									<tbody>
										{test.samples.map((s, i) => (
											<tr key={i} className="border-t border-border-secondary text-text-secondary">
												<td className="py-1 pr-2 font-mono">{s.time.slice(0, 19)}</td>
												<td className="py-1 pr-2 font-mono">
													{s.method} {s.path} {s.status}
												</td>
												<td className="py-1 pr-2 font-mono">
													{s.client} {s.country}
												</td>
												<td className="py-1 pr-2">{s.app || s.route}</td>
												<td className="py-1">
													{s.traceId && inWorkspace(traceLogsHref({ traceId: s.traceId, around: s.time.includes("T") ? s.time : `${s.time.slice(0, 19).replace(" ", "T")}Z` })) ? (
														<Link className="text-brand-secondary hover:underline" href={inWorkspace(traceLogsHref({ traceId: s.traceId, around: s.time.includes("T") ? s.time : `${s.time.slice(0, 19).replace(" ", "T")}Z` }))!}>
															{m.SR_OPEN_REQUEST_LOGS}
														</Link>
													) : (
														"—"
													)}
												</td>
											</tr>
										))}
									</tbody>
								</table>
							) : null}
							{test.compiled ? <CompiledLayers compiled={test.compiled} /> : null}
						</div>
					) : null}
				</section>
				)}
				{error ? (
					<p role="alert" className="text-sm text-error-primary">
						{error}
					</p>
				) : null}
			</SlideoutMenu.Content>
			<SlideoutMenu.Footer className="flex justify-end gap-2">
				<Button size="sm" color="secondary" onPress={onClose}>
					{m.SR_CANCEL}
				</Button>
				<Button size="sm" color="primary" isDisabled={!kindAllowed} onPress={apply}>
					{rule ? m.SR_APPLY_EDIT : m.SR_APPLY_ADD}
				</Button>
			</SlideoutMenu.Footer>
		</SlideoutMenu>
	);
}

/** SHIELD: identity-aware access — the environment's identity providers to choose from. */
function ProviderPicker({ providers, value, onChange, hint }: { providers: ProviderOption[] | null; value: string[]; onChange: (v: string[]) => void; hint: string }) {
	const m = getMessage();
	const toggle = (slug: string) => onChange(value.includes(slug) ? value.filter((x) => x !== slug) : [...value, slug]);
	return (
		<div className="flex flex-col gap-1">
			<span className="text-sm font-medium text-text-secondary">{m.SR_SIGN_IN_PROVIDERS}</span>
			{providers === null ? (
				<p className="text-xs text-tertiary" aria-busy="true">
					…
				</p>
			) : providers.length === 0 ? (
				<p className="text-xs text-tertiary">
					{m.SR_SIGN_IN_NO_PROVIDERS}{" "}
					<Link className="text-brand-secondary underline" href="/security/identity-providers">
						{m.SR_SIGN_IN_ADD_PROVIDER}
					</Link>
				</p>
			) : (
				<div className="flex flex-wrap gap-2" role="group" aria-label={m.SR_SIGN_IN_PROVIDERS}>
					{providers.map((p) => (
						<Button key={p.slug} size="xs" color={value.includes(p.slug) ? "primary" : "secondary"} isDisabled={!p.enabled && !value.includes(p.slug)} onPress={() => toggle(p.slug)}>
							{p.name}
						</Button>
					))}
				</div>
			)}
			<span className="text-xs text-tertiary">{hint}</span>
		</div>
	);
}

/** SHIELD: identity-aware access — emails, groups and email domains. */
function WhoFields({ users, groups, domains, onChange }: { users: string; groups: string; domains: string; onChange: (k: "users" | "groups" | "domains", v: string) => void }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-2">
			<label className="flex flex-col gap-1">
				<span className="text-sm font-medium text-text-secondary">{m.SR_SIGN_IN_GROUPS}</span>
				<textarea aria-label={m.SR_SIGN_IN_GROUPS} className={AREA} rows={2} value={groups} onChange={(e) => onChange("groups", e.target.value)} />
			</label>
			<label className="flex flex-col gap-1">
				<span className="text-sm font-medium text-text-secondary">{m.SR_SIGN_IN_USERS}</span>
				<textarea aria-label={m.SR_SIGN_IN_USERS} className={AREA} rows={2} value={users} onChange={(e) => onChange("users", e.target.value)} />
			</label>
			<Input size="sm" label={m.SR_SIGN_IN_DOMAINS} value={domains} onChange={(v) => onChange("domains", v)} />
			<span className="text-xs text-tertiary">{m.SR_SIGN_IN_WHO_HINT}</span>
		</div>
	);
}

/** What a rule compiles to, layer by layer, with every note. */
export function CompiledLayers({ compiled }: { compiled: TestView["compiled"] & object }) {
	const m = getMessage();
	const layers = [
		{ key: "edge", label: m.SR_LAYER_LABELS.edge, results: [{ app: null as string | null, r: compiled.edge }] },
		{ key: "rasp", label: m.SR_LAYER_LABELS.rasp, results: compiled.rasp.map((r) => ({ app: r.app as string | null, r })) },
		{ key: "sdk_guard", label: m.SR_LAYER_LABELS.sdk_guard, results: [{ app: null as string | null, r: compiled.sdkGuard }] },
		// SHIELD: network layer — a port rule's own layer, and the HTTP layers shown as not applicable to it.
		...(compiled.network ? [{ key: "network", label: m.SR_LAYER_LABELS.network, results: [{ app: null as string | null, r: compiled.network }] }] : []),
		...(compiled.network && compiled.network.status !== "not_applicable"
			? (["edge", "rasp"] as const).map((l) => ({ key: `${l}-http`, label: m.SR_LAYER_LABELS[l], results: [{ app: null as string | null, r: { layer: l, status: "not_applicable" as const, notes: [{ code: "network_http_only" as const }], outputs: [] } }] }))
			: []),
		// SHIELD: host agent — what the host sees after the fact.
		...(compiled.host ? [{ key: "host", label: m.SR_LAYER_LABELS.host, results: [{ app: null as string | null, r: compiled.host }] }] : []),
		// SHIELD: Defend (the app-protection API).
		...(compiled.defend ? [{ key: "sdk_defend", label: m.SR_LAYER_LABELS.sdk_defend, results: [{ app: null as string | null, r: compiled.defend }] }] : []),
	];
	// SHIELD: the protection triangle — the layers that enforce this rule together, and what a missing one adds.
	const tri = compiled.network && compiled.network.status !== "not_applicable" ? null : triangleCoverage(compiled);
	return (
		<div className="flex flex-col gap-2">
			{tri && (tri.enforcing.length || tri.reporting.length || tri.addable.length) ? (
				<p className="text-xs text-text-secondary">
					{m.TRI_COVERAGE(tri.enforcing.map((l) => m.TRI_LAYERS[l]), tri.reporting.map((l) => m.TRI_LAYERS[l]))}
					{tri.addable.map((l) => (
						<span key={l} className="block text-tertiary">
							{m.TRI_ADD[l]}
						</span>
					))}
				</p>
			) : null}
			{layers.map((layer) =>
				layer.results
					.filter(({ r }) => r && (r.status !== "not_applicable" || r.notes.length))
					.map(({ app, r }, i) => (
						<div key={`${layer.key}-${app ?? i}`} className="flex flex-col gap-1 rounded-lg bg-bg-secondary p-2">
							<div className="flex flex-wrap items-center gap-2">
								<span className="text-xs font-semibold text-text-primary">{layer.label}</span>
								{app ? <span className="text-xs text-tertiary">{app}</span> : null}
								<Badge size="sm" color={STATUS_COLOR[r.status]}>
									{m.SR_STATUS_LABELS[r.status]}
								</Badge>
							</div>
							{r.outputs.length ? <p className="font-mono text-xs text-text-secondary">{r.outputs.map((o) => `${m.SR_OUTPUT_LABELS[o.code] ?? m.EFW_OUTPUT_LABELS[o.code] ?? m.NFW_OUTPUT_LABELS[o.code] ?? o.code}: ${o.value}`).join(" · ")}</p> : null}
							{r.notes.map((n, j) => (
								<p key={j} className={n.code === "edge_not_enforced_instances" ? "text-xs font-semibold text-error-primary" : "text-xs text-tertiary"}>
									{noteText(n)}
								</p>
							))}
						</div>
					))
			)}
		</div>
	);
}
