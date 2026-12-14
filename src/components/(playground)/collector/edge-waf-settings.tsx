"use client";

// SHIELD: WAF & RASP → WAF: the console-managed WAF
// settings enrolled Edge instances apply (lib/platform/edge/waf-settings.ts).
// SHIELD: Edge WAF sub-tabs — one form in tabs, with a sticky save bar.

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Loader2, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import Link from "next/link";
import getMessage from "@/constants/messages";
import { SECURITY_RULES_PATH } from "@/lib/security/rules/view";
import { WAF_SETTINGS_TABS, type WafSettingsTab } from "@/lib/security/rules/waf-tabs";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import EdgeAIAppControls from "@/components/(playground)/collector/edge-ai-app-controls";
import EdgeAIAgentsControls, { validRetryAfter } from "@/components/(playground)/collector/edge-ai-agents-controls";
// SHIELD: per-route exemptions — decoys, IP bans, honeypots and reputation on one route.
import EdgeExemptionControls from "@/components/(playground)/collector/edge-exemption-controls";
// SHIELD: trusted device keys — a route's device mode and required paths.
import EdgeDeviceControls from "@/components/(playground)/collector/edge-device-controls";
// SHIELD: per-route request limits.
import EdgeLimitsControls from "@/components/(playground)/collector/edge-limits-controls";
import { parseEdgeLimits } from "@/lib/platform/edge/request-limits";
import type { EdgeSettingsView } from "@/lib/platform/edge/store";
import {
	EDGE_CLIENT_ACTIONS,
	EDGE_FEED_PRESETS,
	EDGE_GEO_SOURCES,
	MAX_EDGE_FEEDS,
	emptyEdgeWaf,
	emptyRouteSettings,
	challengePathsToText,
	geoRulesToText,
	isDecoyPath,
	parseFeed,
	type EdgeClientAction,
	type EdgeFeed,
	type EdgeGeoSource,
	type EdgeWafExclusion,
	type EdgeWafRouteSettings,
	type EdgeWafSettings,
} from "@/lib/platform/edge/waf-settings";

const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const SELECT = "flex h-9 w-full rounded-md border border-stone-200 bg-transparent px-3 text-sm dark:border-stone-800";
const ROUTE_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;

const splitList = (text: string) =>
	text
		.split(/[\s,]+/)
		.map((s) => s.trim())
		.filter(Boolean);

function RouteControls({
	id,
	value,
	onChange,
	disabled,
}: {
	id: string;
	value: EdgeWafRouteSettings;
	onChange: (v: EdgeWafRouteSettings) => void;
	disabled: boolean;
}) {
	const m = getMessage();
	return (
		<div className="grid gap-3 sm:grid-cols-3">
			<div className="space-y-1.5">
				<Label htmlFor={`${id}-enabled`}>{m.EDGE_WAF_ENABLED}</Label>
				<select
					id={`${id}-enabled`}
					className={SELECT}
					disabled={disabled}
					value={value.enabled === null ? "" : value.enabled ? "on" : "off"}
					onChange={(e) => onChange({ ...value, enabled: e.target.value === "" ? null : e.target.value === "on" })}
				>
					<option value="">{m.EDGE_WAF_FROM_FILE}</option>
					<option value="on">{m.EDGE_WAF_ON}</option>
					<option value="off">{m.EDGE_WAF_OFF}</option>
				</select>
			</div>
			<div className="space-y-1.5">
				<Label htmlFor={`${id}-mode`}>{m.EDGE_WAF_MODE}</Label>
				<select
					id={`${id}-mode`}
					className={SELECT}
					disabled={disabled}
					value={value.mode ?? ""}
					onChange={(e) => onChange({ ...value, mode: e.target.value === "" ? null : (e.target.value as "monitor" | "block") })}
				>
					<option value="">{m.EDGE_WAF_FROM_FILE}</option>
					<option value="monitor">{m.EDGE_WAF_MODES.monitor}</option>
					<option value="block">{m.EDGE_WAF_MODES.block}</option>
				</select>
			</div>
			<div className="space-y-1.5">
				<Label htmlFor={`${id}-paranoia`}>{m.EDGE_WAF_PARANOIA}</Label>
				<select
					id={`${id}-paranoia`}
					className={SELECT}
					disabled={disabled}
					value={value.paranoiaLevel ?? ""}
					onChange={(e) => onChange({ ...value, paranoiaLevel: e.target.value === "" ? null : Number(e.target.value) })}
				>
					<option value="">{m.EDGE_WAF_FROM_FILE}</option>
					{[1, 2, 3, 4].map((n) => (
						<option key={n} value={n}>
							{n}
						</option>
					))}
				</select>
			</div>
			<div className="space-y-1.5">
				<Label htmlFor={`${id}-threshold`}>{m.EDGE_WAF_THRESHOLD}</Label>
				<Input
					id={`${id}-threshold`}
					type="number"
					min={1}
					max={1000}
					disabled={disabled}
					placeholder={m.EDGE_WAF_THRESHOLD_PLACEHOLDER}
					value={value.inboundThreshold ?? ""}
					onChange={(e) => {
						const n = Number(e.target.value);
						onChange({ ...value, inboundThreshold: e.target.value === "" || !Number.isInteger(n) ? null : n });
					}}
				/>
			</div>
			<div className="space-y-1.5">
				<Label htmlFor={`${id}-rate`}>{m.EDGE_RATE_LIMIT}</Label>
				<Input
					id={`${id}-rate`}
					type="number"
					min={0}
					step="any"
					disabled={disabled}
					placeholder={m.EDGE_WAF_FROM_FILE}
					value={value.rateLimit?.requestsPerSecond ?? ""}
					onChange={(e) => {
						const n = Number(e.target.value);
						onChange({
							...value,
							rateLimit: e.target.value === "" || !Number.isFinite(n) || n < 0 ? null : { requestsPerSecond: n, burst: value.rateLimit?.burst ?? 0 },
						});
					}}
				/>
			</div>
			<div className="space-y-1.5">
				<Label htmlFor={`${id}-burst`}>{m.EDGE_RATE_BURST}</Label>
				<Input
					id={`${id}-burst`}
					type="number"
					min={0}
					disabled={disabled || !value.rateLimit}
					placeholder={m.EDGE_RATE_BURST_PLACEHOLDER}
					value={value.rateLimit?.burst || ""}
					onChange={(e) => {
						const n = Number(e.target.value);
						if (!value.rateLimit) return;
						onChange({ ...value, rateLimit: { ...value.rateLimit, burst: e.target.value === "" || !Number.isInteger(n) || n < 0 ? 0 : n } });
					}}
				/>
			</div>
			<div className="space-y-1.5 sm:col-span-3">
				<Label htmlFor={`${id}-security-cookie`}>{m.EDGE_SECURITY_COOKIE}</Label>
				<select
					id={`${id}-security-cookie`}
					className={`${SELECT} sm:max-w-xs`}
					disabled={disabled}
					aria-describedby={`${id}-security-cookie-hint`}
					value={value.securityCookie == null ? "" : value.securityCookie ? "on" : "off"}
					onChange={(e) => onChange({ ...value, securityCookie: e.target.value === "" ? null : e.target.value === "on" })}
				>
					<option value="">{m.EDGE_WAF_FROM_FILE}</option>
					<option value="on">{m.EDGE_WAF_ON}</option>
					<option value="off">{m.EDGE_WAF_OFF}</option>
				</select>
				<p id={`${id}-security-cookie-hint`} className={MUTED}>
					{m.EDGE_SECURITY_COOKIE_HINT}
				</p>
			</div>
			<EdgeExemptionControls id={id} value={value} onChange={onChange} disabled={disabled} />
			<EdgeDeviceControls id={id} value={value} onChange={onChange} disabled={disabled} />
		</div>
	);
}


/** SHIELD: security rules engine — the lists here are rules of the rule set: shown read-only, changed on the Rules page. */
function ManagedByRules() {
	const m = getMessage();
	return (
		<p role="note" className="rounded-md bg-stone-50 px-3 py-2 text-xs text-stone-600 dark:bg-stone-900 dark:text-stone-300">
			{m.SR_READ_ONLY_EDGE_LISTS}{" "}
			<Link href={SECURITY_RULES_PATH} className="font-medium text-sky-700 underline-offset-2 hover:underline dark:text-sky-400">
				{m.SR_OPEN_RULES}
			</Link>
		</p>
	);
}

/** SHIELD: Edge WAF sub-tabs — a read-only list on a tab without the full banner: one short link to where it is changed. */
function ManagedInRulesLink() {
	const m = getMessage();
	return (
		<Link href={SECURITY_RULES_PATH} className="text-xs font-medium text-sky-700 underline-offset-2 hover:underline dark:text-sky-400">
			{m.EDGE_WAF_MANAGED_IN_RULES}
		</Link>
	);
}

/**
 * SHIELD: Edge WAF sub-tabs — the PUT body, exactly as the single form built
 * it: the lists (access, exclusions, browser check paths, country rules) are
 * the rule set's and go back as loaded; the decoys are the parsed text box.
 * Also what "unsaved changes" compares, so a change is what would be saved.
 */
export function edgeWafSaveBody(waf: EdgeWafSettings, decoys: string[]): string {
	return JSON.stringify({
		// SHIELD: security rules engine — the lists (access, exclusions, browser check paths, country rules) are the rule set's: sent back as loaded.
		waf: {
			...waf,
			deception: { ...waf.deception, paths: decoys },
			geo: { ...waf.geo, maxmindAccountId: waf.geo.source === "maxmind" ? waf.geo.maxmindAccountId : null },
		},
	});
}

type FormTab = Exclude<WafSettingsTab, "overview">;

/**
 * SHIELD: Edge WAF sub-tabs — the console-managed firewall settings, one form
 * split into tabs (lib/security/rules/waf-tabs.ts). The form stays mounted
 * whichever tab shows, so switching tabs keeps every edit; a sticky bar on
 * every tab says when there are unsaved changes and saves (one PUT, as
 * before) or discards them. Overview is the caller's (status, not settings).
 */
export default function EdgeWafSettingsCard({
	reloadKey,
	onSaved,
	tab,
	onSelectTab,
	overview,
	readOnlyNote = null,
	onDirtyChange,
}: {
	reloadKey: string;
	onSaved?: () => void;
	/** The tab shown; the caller keeps it in ?wafTab=. Absent: the form keeps its own, starting at Overview. */
	tab?: WafSettingsTab;
	onSelectTab?: (tab: WafSettingsTab) => void;
	/** What the Overview tab shows. */
	overview?: ReactNode;
	/** Set when the person may not change these settings: shown, and every control is disabled. */
	readOnlyNote?: string | null;
	onDirtyChange?: (dirty: boolean) => void;
}) {
	const m = getMessage();
	const [ownTab, setOwnTab] = useState<WafSettingsTab>("overview");
	const active = tab ?? ownTab;
	const select = onSelectTab ?? setOwnTab;
	const [waf, setWaf] = useState<EdgeWafSettings>(emptyEdgeWaf());
	const [baseline, setBaseline] = useState<EdgeWafSettings>(emptyEdgeWaf());
	const [allowText, setAllowText] = useState("");
	const [denyText, setDenyText] = useState("");
	const [decoyText, setDecoyText] = useState("");
	const [challengeText, setChallengeText] = useState("");
	const [geoText, setGeoText] = useState("");
	const [feedDraft, setFeedDraft] = useState<{ name: string; url: string }>({ name: "", url: "" });
	const [newRoute, setNewRoute] = useState("");
	const { data, error, isLoading, fireRequest } = useFetchWrapper<EdgeSettingsView>();
	const { fireRequest: save, isLoading: saving } = useFetchWrapper<EdgeSettingsView>();
	const load = useCallback(() => fireRequest({ requestType: "GET", url: "/api/edge/settings" }), [fireRequest]);
	const readOnly = readOnlyNote !== null;
	const locked = saving || readOnly;

	const apply = (next: EdgeWafSettings) => {
		setWaf(next);
		setBaseline(next);
		setAllowText(next.access.allow.join("\n"));
		setDenyText(next.access.deny.join("\n"));
		setDecoyText(next.deception.paths.join("\n"));
		setChallengeText(challengePathsToText(next.bots.challengePaths));
		setGeoText(geoRulesToText(next.geo.rules));
	};

	const dirty = edgeWafSaveBody(waf, splitList(decoyText)) !== edgeWafSaveBody(baseline, splitList(baseline.deception.paths.join("\n")));
	useEffect(() => {
		onDirtyChange?.(dirty);
	}, [dirty, onDirtyChange]);

	const addFeed = (candidate: EdgeFeed) => {
		const feed = parseFeed(candidate);
		if (!feed || waf.feeds.some((f) => f.name === feed.name) || waf.feeds.length >= MAX_EDGE_FEEDS) {
			toast.error(m.EDGE_FEED_INVALID);
			return false;
		}
		setWaf({ ...waf, feeds: [...waf.feeds, feed] });
		return true;
	};

	const setFeed = (name: string, patch: Partial<EdgeFeed>) => setWaf({ ...waf, feeds: waf.feeds.map((f) => (f.name === name ? { ...f, ...patch } : f)) });

	useEffect(() => {
		load();
	}, [load, reloadKey]);

	useEffect(() => {
		if (data?.waf) apply(data.waf);
	}, [data]);

	const addRoute = () => {
		const name = newRoute.trim();
		if (!ROUTE_NAME.test(name) || waf.routes[name]) return;
		setWaf({ ...waf, routes: { ...waf.routes, [name]: emptyRouteSettings() } });
		setNewRoute("");
	};

	const togglePack = (id: string, on: boolean) =>
		setWaf({ ...waf, rulePacks: on ? [...waf.rulePacks.filter((p) => p !== id), id] : waf.rulePacks.filter((p) => p !== id) });

	const discard = () => {
		apply(baseline);
		setFeedDraft({ name: "", url: "" });
		setNewRoute("");
	};

	const onSave = () => {
		const decoys = splitList(decoyText);
		const badDecoy = decoys.find((p) => !isDecoyPath(p));
		if (badDecoy) {
			toast.error(m.EDGE_DECOY_INVALID(badDecoy));
			return;
		}
		// SHIELD: AI attack agents — a Retry-After Edge would refuse is caught before saving.
		if ([waf.defaults, ...Object.values(waf.routes)].some((r) => !validRetryAfter(r.aiAgents?.retryAfterSeconds ?? null))) {
			toast.error(m.EDGE_AI_AGENTS_RETRY_AFTER_INVALID);
			return;
		}
		if (waf.geo.source === "maxmind" && !/^\d{1,12}$/.test(waf.geo.maxmindAccountId ?? "")) {
			toast.error(m.EDGE_GEO_MAXMIND_ACCOUNT_INVALID);
			return;
		}
		// SHIELD: per-route request limits — a value Edge would refuse is caught before saving.
		if (waf.limits && !parseEdgeLimits(waf.limits)) {
			toast.error(m.EDGE_LIMITS_INVALID);
			return;
		}
		save({
			requestType: "PUT",
			url: "/api/edge/settings",
			body: edgeWafSaveBody(waf, decoys),
			successCb: (res?: EdgeSettingsView) => {
				if (res?.waf) apply(res.waf);
				toast.success(m.EDGE_WAF_SAVED);
				onSaved?.();
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED),
		});
	};

	const describe = (e: EdgeWafExclusion) =>
		[
			e.route,
			e.rules.join(", "),
			e.pathPrefix || "/",
			e.methods?.join(" ") || m.EDGE_WAF_EXCLUSION_ANY,
			e.targets?.join(", ") || m.EDGE_WAF_EXCLUSION_ANY,
		].join(" · ");

	const routeSummary = (v: EdgeWafRouteSettings) =>
		[
			`${m.EDGE_WAF_ENABLED}: ${v.enabled === null ? m.EDGE_WAF_FROM_FILE : v.enabled ? m.EDGE_WAF_ON : m.EDGE_WAF_OFF}`,
			`${m.EDGE_WAF_MODE}: ${v.mode ? m.EDGE_WAF_MODES[v.mode] : m.EDGE_WAF_FROM_FILE}`,
		].join(" · ");

	const routeNames = Object.keys(waf.routes);

	const panels: Record<FormTab, () => ReactNode> = {
		defaults: () => (
			<>
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.EDGE_WAF_DESCRIPTION}</p>
				<p className={MUTED}>{m.EDGE_WAF_NOTE}</p>
				<section className="space-y-2">
					<h3 className="text-sm font-medium text-stone-700 dark:text-stone-200">{m.EDGE_WAF_DEFAULTS}</h3>
					<RouteControls id="edge-waf-defaults" value={waf.defaults} disabled={locked} onChange={(defaults) => setWaf({ ...waf, defaults })} />
					<p className={MUTED}>{m.EDGE_WAF_DEFAULTS_HINT}</p>
				</section>
			</>
		),
		agents: () => (
			<section className="space-y-2">
				<h3 className="text-sm font-medium text-stone-700 dark:text-stone-200">{m.EDGE_WAF_DEFAULTS}</h3>
				<EdgeAIAgentsControls
					id="edge-waf-defaults"
					value={waf.defaults.aiAgents}
					disabled={locked}
					onChange={(aiAgents) => setWaf({ ...waf, defaults: { ...waf.defaults, aiAgents } })}
				/>
				<p className={MUTED}>{m.EDGE_WAF_AGENTS_ROUTES_HINT}</p>
			</section>
		),
		routes: () => (
			<>
				<section className="space-y-2">
					<h3 className="text-sm font-medium text-stone-700 dark:text-stone-200">{m.EDGE_WAF_ROUTES}</h3>
					{routeNames.length === 0 && <p className={MUTED}>{m.EDGE_WAF_ROUTES_EMPTY}</p>}
					{Object.entries(waf.routes).map(([name, value]) => (
						<details key={name} open={routeNames.length <= 3} className="group rounded-md border border-stone-200 dark:border-stone-800">
							<summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-3 py-2">
								<span className="font-mono text-xs">{name}</span>
								<span className={MUTED}>{routeSummary(value)}</span>
							</summary>
							<div className="space-y-2 border-t border-stone-200 p-3 dark:border-stone-800">
								<div className="flex justify-end">
									<Button
										size="sm"
										variant="ghost"
										aria-label={`${m.EDGE_WAF_REMOVE} ${name}`}
										disabled={locked}
										onClick={() => {
											const routes = { ...waf.routes };
											delete routes[name];
											setWaf({ ...waf, routes });
										}}
									>
										<Trash2 className="size-3.5" />
									</Button>
								</div>
								<RouteControls
									id={`edge-waf-route-${name}`}
									value={value}
									disabled={locked}
									onChange={(v) => setWaf({ ...waf, routes: { ...waf.routes, [name]: v } })}
								/>
								<EdgeAIAppControls
									id={`edge-waf-route-${name}`}
									value={value.aiApp}
									disabled={locked}
									onChange={(aiApp) => setWaf({ ...waf, routes: { ...waf.routes, [name]: { ...value, aiApp } } })}
								/>
								<EdgeAIAgentsControls
									id={`edge-waf-route-${name}`}
									value={value.aiAgents}
									disabled={locked}
									onChange={(aiAgents) => setWaf({ ...waf, routes: { ...waf.routes, [name]: { ...value, aiAgents } } })}
								/>
							</div>
						</details>
					))}
					{!readOnly && (
						<div className="flex gap-2">
							<Input
								aria-label={m.EDGE_WAF_ROUTE_NAME}
								placeholder={m.EDGE_WAF_ROUTE_NAME}
								className="max-w-xs font-mono text-xs"
								value={newRoute}
								disabled={locked}
								onChange={(e) => setNewRoute(e.target.value)}
							/>
							<Button size="sm" variant="outline" onClick={addRoute} disabled={locked || !ROUTE_NAME.test(newRoute.trim())}>
								<Plus className="mr-1 size-3.5" />
								{m.EDGE_WAF_ADD_ROUTE}
							</Button>
						</div>
					)}
				</section>

				{/* SHIELD: per-route request limits (edge-limits-controls.tsx). */}
				<EdgeLimitsControls
					limits={waf.limits}
					routes={routeNames}
					disabled={locked}
					onChange={(limits) => {
						const next = { ...waf };
						if (limits) next.limits = limits;
						else delete next.limits;
						setWaf(next);
					}}
				/>

				<section className="space-y-2">
					<div className="flex flex-wrap items-baseline justify-between gap-2">
						<h3 className="text-sm font-medium text-stone-700 dark:text-stone-200">{m.EDGE_WAF_EXCLUSIONS}</h3>
						<ManagedInRulesLink />
					</div>
					<p className={MUTED}>{m.EDGE_WAF_EXCLUSIONS_HINT}</p>
					{waf.exclusions.length === 0 ? (
						<p className={MUTED}>{m.EDGE_WAF_EXCLUSIONS_EMPTY}</p>
					) : (
						<ul className="space-y-1">
							{waf.exclusions.map((e, i) => (
								<li key={`${e.route}-${e.rules.join(",")}-${i}`} className="flex items-start justify-between gap-2 rounded-md border border-stone-200 px-3 py-2 dark:border-stone-800">
									<div className="min-w-0">
										<p className="break-all font-mono text-xs">{describe(e)}</p>
										{e.note && <p className={MUTED}>{e.note}</p>}
									</div>
								</li>
							))}
						</ul>
					)}
				</section>
			</>
		),
		packs: () => (
			<section className="space-y-2">
				<p className={MUTED}>{m.EDGE_WAF_PACKS_HINT}</p>
				{(data?.packs ?? []).length === 0 ? (
					<p className={MUTED}>{m.EDGE_WAF_PACKS_EMPTY}</p>
				) : (
					<ul className="space-y-2">
						{(data?.packs ?? []).map((p) => (
							<li key={p.id} className="flex items-start gap-2">
								<Checkbox
									id={`edge-waf-pack-${p.id}`}
									checked={waf.rulePacks.includes(p.id)}
									disabled={locked}
									onCheckedChange={(v) => togglePack(p.id, v === true)}
								/>
								<div>
									<Label htmlFor={`edge-waf-pack-${p.id}`} className="text-sm">
										{m.EDGE_WAF_PACK_TITLES[p.id] ?? p.title ?? p.id}
										{p.cve && <span className="ml-2 font-mono text-xs text-stone-500">{p.cve}</span>}
									</Label>
									<p className={MUTED}>{m.EDGE_WAF_PACK_DESCRIPTIONS[p.id] ?? p.description}</p>
								</div>
							</li>
						))}
					</ul>
				)}
			</section>
		),
		bots: () => (
			<>
				<section className="space-y-2">
					<h3 className="text-sm font-medium text-stone-700 dark:text-stone-200">{m.EDGE_DECOYS}</h3>
					<p className={MUTED}>{m.EDGE_DECOYS_HINT}</p>
					<div className="grid gap-3 sm:grid-cols-3">
						<div className="space-y-1.5">
							<Label htmlFor="edge-decoy-action">{m.EDGE_DECOY_ACTION}</Label>
							<select
								id="edge-decoy-action"
								className={SELECT}
								disabled={locked}
								value={waf.deception.action ?? ""}
								onChange={(e) =>
									setWaf({ ...waf, deception: { ...waf.deception, action: e.target.value === "" ? null : (e.target.value as EdgeClientAction) } })
								}
							>
								<option value="">{m.EDGE_WAF_FROM_FILE}</option>
								<option value="monitor">{m.EDGE_WAF_MODES.monitor}</option>
								<option value="challenge">{m.EDGE_WAF_MODES.challenge}</option>
								<option value="block">{m.EDGE_WAF_MODES.block}</option>
							</select>
						</div>
						<div className="space-y-1.5">
							<Label htmlFor="edge-decoy-ttl">{m.EDGE_DECOY_TTL}</Label>
							<Input
								id="edge-decoy-ttl"
								type="number"
								min={1}
								max={10080}
								disabled={locked}
								placeholder={m.EDGE_DECOY_TTL_PLACEHOLDER}
								value={waf.deception.ttlMinutes ?? ""}
								onChange={(e) => {
									const n = Number(e.target.value);
									setWaf({ ...waf, deception: { ...waf.deception, ttlMinutes: e.target.value === "" || !Number.isInteger(n) || n < 1 ? null : n } });
								}}
							/>
						</div>
						<div className="space-y-1.5">
							<Label htmlFor="edge-decoy-paths">{m.EDGE_DECOY_PATHS}</Label>
							<Textarea
								id="edge-decoy-paths"
								rows={3}
								className="font-mono text-xs"
								placeholder={"/wp-admin\n/.git"}
								value={decoyText}
								disabled={locked}
								onChange={(e) => setDecoyText(e.target.value)}
							/>
						</div>
					</div>
				</section>

				<section className="space-y-2">
					<h3 className="text-sm font-medium text-stone-700 dark:text-stone-200">{m.EDGE_BAN}</h3>
					<p className={MUTED}>{m.EDGE_BAN_HINT}</p>
					<div className="flex items-center gap-2">
						<Checkbox
							id="edge-ban-manage"
							checked={waf.reputation !== null}
							disabled={locked}
							onCheckedChange={(v) =>
								setWaf({ ...waf, reputation: v === true ? { threshold: 5, windowMinutes: 10, banMinutes: 60, action: "monitor" } : null })
							}
						/>
						<Label htmlFor="edge-ban-manage" className="text-sm">
							{m.EDGE_BAN_MANAGE}
						</Label>
					</div>
					{waf.reputation && (
						<div className="grid gap-3 sm:grid-cols-4">
							{(
								[
									["threshold", m.EDGE_BAN_THRESHOLD, 0, 10000],
									["windowMinutes", m.EDGE_BAN_WINDOW, 1, 1440],
									["banMinutes", m.EDGE_BAN_DURATION, 1, 43200],
								] as const
							).map(([field, label, min, max]) => (
								<div key={field} className="space-y-1.5">
									<Label htmlFor={`edge-ban-${field}`}>{label}</Label>
									<Input
										id={`edge-ban-${field}`}
										type="number"
										min={min}
										max={max}
										disabled={locked}
										value={waf.reputation?.[field] ?? ""}
										onChange={(e) => {
											const n = Number(e.target.value);
											if (!waf.reputation || !Number.isInteger(n)) return;
											setWaf({ ...waf, reputation: { ...waf.reputation, [field]: Math.min(max, Math.max(min, n)) } });
										}}
									/>
								</div>
							))}
							<div className="space-y-1.5">
								<Label htmlFor="edge-ban-action">{m.EDGE_BAN_ACTION}</Label>
								<select
									id="edge-ban-action"
									className={SELECT}
									disabled={locked}
									value={waf.reputation.action}
									onChange={(e) => waf.reputation && setWaf({ ...waf, reputation: { ...waf.reputation, action: e.target.value as EdgeClientAction } })}
								>
									<option value="monitor">{m.EDGE_WAF_MODES.monitor}</option>
									<option value="challenge">{m.EDGE_WAF_MODES.challenge}</option>
									<option value="block">{m.EDGE_WAF_MODES.block}</option>
								</select>
							</div>
						</div>
					)}
				</section>

				<section className="space-y-2">
					<h3 className="text-sm font-medium text-stone-700 dark:text-stone-200">{m.EDGE_BOTS}</h3>
					<p className={MUTED}>{m.EDGE_BOTS_HINT}</p>
					<div className="grid gap-3 sm:grid-cols-3">
						<div className="space-y-1.5">
							<Label htmlFor="edge-bots-verify">{m.EDGE_BOTS_VERIFY}</Label>
							<select
								id="edge-bots-verify"
								className={SELECT}
								disabled={locked}
								value={waf.bots.verify === null ? "" : waf.bots.verify ? "on" : "off"}
								onChange={(e) => setWaf({ ...waf, bots: { ...waf.bots, verify: e.target.value === "" ? null : e.target.value === "on" } })}
							>
								<option value="">{m.EDGE_WAF_FROM_FILE}</option>
								<option value="on">{m.EDGE_BOTS_ON}</option>
								<option value="off">{m.EDGE_BOTS_OFF}</option>
							</select>
						</div>
						<div className="space-y-1.5">
							<Label htmlFor="edge-bots-fake">{m.EDGE_BOTS_FAKE_ACTION}</Label>
							<select
								id="edge-bots-fake"
								className={SELECT}
								disabled={locked}
								value={waf.bots.fakeAction ?? ""}
								onChange={(e) => setWaf({ ...waf, bots: { ...waf.bots, fakeAction: e.target.value === "" ? null : (e.target.value as EdgeClientAction) } })}
							>
								<option value="">{m.EDGE_WAF_FROM_FILE}</option>
								{EDGE_CLIENT_ACTIONS.map((a) => (
									<option key={a} value={a}>
										{m.EDGE_WAF_MODES[a]}
									</option>
								))}
							</select>
						</div>
						<div className="space-y-1.5">
							<Label htmlFor="edge-challenge-paths">{m.EDGE_CHALLENGE_PATHS}</Label>
							<Textarea
								id="edge-challenge-paths"
								rows={3}
								className="font-mono text-xs"
								placeholder={"/login\nweb /signup"}
								value={challengeText}
								readOnly
								disabled
							/>
							<ManagedInRulesLink />
						</div>
					</div>
					<p className={MUTED}>{m.EDGE_CHALLENGE_PATHS_HINT}</p>
				</section>
			</>
		),
		threats: () => (
			<>
				<ManagedByRules />
				<section className="space-y-2">
					<h3 className="text-sm font-medium text-stone-700 dark:text-stone-200">{m.EDGE_FEEDS}</h3>
					<p className={MUTED}>{m.EDGE_FEEDS_HINT}</p>
					{waf.feeds.length === 0 ? (
						<p className={MUTED}>{m.EDGE_FEEDS_EMPTY}</p>
					) : (
						<ul className="space-y-1">
							{waf.feeds.map((f) => (
								<li key={f.name} className="flex flex-wrap items-center gap-2 rounded-md border border-stone-200 px-3 py-2 dark:border-stone-800">
									<div className="min-w-0 flex-1">
										<p className="font-mono text-xs">{f.name}</p>
										<p className={`break-all ${MUTED}`}>{f.url}</p>
									</div>
									<select
										aria-label={m.EDGE_FEED_ACTION(f.name)}
										className={`${SELECT} w-auto`}
										disabled={locked}
										value={f.action}
										onChange={(e) => setFeed(f.name, { action: e.target.value as EdgeClientAction })}
									>
										<option value="monitor">{m.EDGE_WAF_MODES.monitor}</option>
										<option value="challenge">{m.EDGE_WAF_MODES.challenge}</option>
										<option value="block">{m.EDGE_WAF_MODES.block}</option>
									</select>
									<Button
										size="sm"
										variant="ghost"
										aria-label={`${m.EDGE_WAF_REMOVE} ${f.name}`}
										disabled={locked}
										onClick={() => setWaf({ ...waf, feeds: waf.feeds.filter((x) => x.name !== f.name) })}
									>
										<Trash2 className="size-3.5" />
									</Button>
								</li>
							))}
						</ul>
					)}
					{!readOnly && (
						<>
							<div className="flex flex-wrap gap-2">
								{EDGE_FEED_PRESETS.filter((p) => !waf.feeds.some((f) => f.name === p.name)).map((p) => (
									<Button key={p.name} size="sm" variant="outline" disabled={locked} onClick={() => addFeed(p)}>
										<Plus className="mr-1 size-3.5" />
										{m.EDGE_FEED_PRESETS[p.name] ?? p.name}
									</Button>
								))}
							</div>
							<div className="grid gap-2 sm:grid-cols-[1fr_2fr_auto]">
								<Input
									aria-label={m.EDGE_FEED_NAME}
									placeholder={m.EDGE_FEED_NAME}
									className="font-mono text-xs"
									value={feedDraft.name}
									disabled={locked}
									onChange={(e) => setFeedDraft({ ...feedDraft, name: e.target.value })}
								/>
								<Input
									aria-label={m.EDGE_FEED_URL}
									placeholder="https://"
									className="font-mono text-xs"
									value={feedDraft.url}
									disabled={locked}
									onChange={(e) => setFeedDraft({ ...feedDraft, url: e.target.value })}
								/>
								<Button
									size="sm"
									variant="outline"
									disabled={locked || !feedDraft.name.trim() || !feedDraft.url.trim()}
									onClick={() => {
										if (addFeed({ name: feedDraft.name.trim(), url: feedDraft.url.trim(), action: "monitor", refreshHours: 6 })) setFeedDraft({ name: "", url: "" });
									}}
								>
									<Plus className="mr-1 size-3.5" />
									{m.EDGE_FEED_ADD}
								</Button>
							</div>
						</>
					)}
				</section>

				<section className="space-y-2">
					<h3 className="text-sm font-medium text-stone-700 dark:text-stone-200">{m.EDGE_GEO}</h3>
					<p className={MUTED}>{m.EDGE_GEO_HINT}</p>
					<div className="grid gap-3 sm:grid-cols-3">
						<div className="space-y-1.5">
							<Label htmlFor="edge-geo-source">{m.EDGE_GEO_SOURCE}</Label>
							<select
								id="edge-geo-source"
								className={SELECT}
								disabled={locked}
								value={waf.geo.source ?? ""}
								onChange={(e) => setWaf({ ...waf, geo: { ...waf.geo, source: e.target.value === "" ? null : (e.target.value as EdgeGeoSource) } })}
							>
								<option value="">{m.EDGE_WAF_FROM_FILE}</option>
								{EDGE_GEO_SOURCES.map((s) => (
									<option key={s} value={s}>
										{m.EDGE_GEO_SOURCES[s]}
									</option>
								))}
							</select>
							{waf.geo.source === "dbip" && (
								<p className={MUTED}>
									<a href="https://db-ip.com" target="_blank" rel="noopener noreferrer" className="underline">
										{m.EDGE_GEO_ATTRIBUTION}
									</a>
								</p>
							)}
						</div>
						{waf.geo.source === "maxmind" && (
							<div className="space-y-1.5">
								<Label htmlFor="edge-geo-maxmind">{m.EDGE_GEO_MAXMIND_ACCOUNT}</Label>
								<Input
									id="edge-geo-maxmind"
									inputMode="numeric"
									value={waf.geo.maxmindAccountId ?? ""}
									disabled={locked}
									onChange={(e) => setWaf({ ...waf, geo: { ...waf.geo, maxmindAccountId: e.target.value.trim() || null } })}
								/>
								<p className={MUTED}>{m.EDGE_GEO_MAXMIND_HINT}</p>
							</div>
						)}
						<div className="space-y-1.5 sm:col-span-3">
							<Label htmlFor="edge-geo-rules">{m.EDGE_GEO_RULES}</Label>
							<Textarea
								id="edge-geo-rules"
								rows={4}
								className="font-mono text-xs"
								placeholder={"block KP IR\nchallenge except US CA\nweb: block AS14061"}
								value={geoText}
								readOnly
								disabled
							/>
						</div>
					</div>
				</section>

				<section className="space-y-2">
					<h3 className="text-sm font-medium text-stone-700 dark:text-stone-200">{m.EDGE_WAF_ACCESS}</h3>
					<div className="grid gap-3 sm:grid-cols-2">
						<div className="space-y-1.5">
							<Label htmlFor="edge-waf-allow">{m.EDGE_WAF_ACCESS_ALLOW}</Label>
							<Textarea id="edge-waf-allow" rows={4} className="font-mono text-xs" value={allowText} readOnly disabled />
						</div>
						<div className="space-y-1.5">
							<Label htmlFor="edge-waf-deny">{m.EDGE_WAF_ACCESS_DENY}</Label>
							<Textarea id="edge-waf-deny" rows={4} className="font-mono text-xs" value={denyText} readOnly disabled />
						</div>
					</div>
				</section>
			</>
		),
	};

	return (
		<div className="flex w-full flex-col gap-4">
			<div role="tablist" aria-label={m.EDGE_WAF_TABS_LABEL} className="flex max-w-full flex-wrap gap-1 self-start rounded-lg bg-bg-secondary p-1">
				{WAF_SETTINGS_TABS.map((t) => (
					<button
						key={t}
						type="button"
						role="tab"
						aria-selected={active === t}
						onClick={() => select(t)}
						className={`rounded-md px-3 py-1.5 text-sm font-medium ${active === t ? "bg-bg-primary text-text-primary shadow-xs" : "text-tertiary hover:text-text-secondary"}`}
					>
						{m.EDGE_WAF_TAB_LABELS[t]}
					</button>
				))}
			</div>
			<div role="tabpanel" aria-label={m.EDGE_WAF_TAB_LABELS[active]} className="flex flex-col gap-4">
				{active === "overview" ? (
					overview
				) : (
					<Card className="w-full max-w-4xl">
						<CardHeader className="pb-4">
							<CardTitle className="flex items-center gap-2 text-base">
								<ShieldCheck className="size-4" />
								{m.EDGE_WAF_TAB_LABELS[active]}
							</CardTitle>
						</CardHeader>
						<CardContent className="space-y-6">
							{isLoading && !data ? (
								<div role="status" aria-label={m.EDGE_WAF_LOADING} className="h-24 animate-pulse bg-stone-100 dark:bg-stone-900" />
							) : error && !data ? (
								<div role="alert" className="flex items-center justify-between gap-3 text-sm text-red-600 dark:text-red-400">
									<span>{m.EDGE_WAF_LOAD_FAILED}</span>
									<Button size="sm" variant="outline" onClick={load}>
										{m.EDGE_RETRY}
									</Button>
								</div>
							) : (
								<>
									{readOnly ? <p className="rounded-md bg-stone-50 px-3 py-2 text-sm text-stone-600 dark:bg-stone-900 dark:text-stone-300">{readOnlyNote}</p> : null}
									{panels[active]()}
								</>
							)}
						</CardContent>
					</Card>
				)}
			</div>
			{dirty && !readOnly ? (
				<div
					role="region"
					aria-label={m.EDGE_WAF_UNSAVED}
					className="sticky bottom-0 z-10 flex max-w-4xl flex-wrap items-center gap-3 rounded-xl bg-bg-primary p-3 shadow-lg ring-1 ring-border-secondary"
				>
					<span className="text-sm font-medium text-text-primary">{m.EDGE_WAF_UNSAVED}</span>
					<div className="ml-auto flex gap-2">
						<Button size="sm" variant="outline" onClick={discard} disabled={saving}>
							{m.EDGE_WAF_DISCARD}
						</Button>
						<Button size="sm" onClick={onSave} disabled={saving}>
							{saving && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
							{m.EDGE_WAF_SAVE_SHORT}
						</Button>
					</div>
				</div>
			) : null}
		</div>
	);
}
