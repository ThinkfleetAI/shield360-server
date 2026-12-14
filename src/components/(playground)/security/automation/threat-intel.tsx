"use client";

/**
 * SHIELD: threat intel — the Threat intel tab of Security → Rules (was its own
 * page, Security → Respond → Threat intel), outcome first:
 *
 *   1. Seen in your traffic  indicators that matched the environment's Edge
 *                            traffic and egress in the last 24 hours / 7 / 30
 *                            days, what was involved, whether it was blocked,
 *                            each opening the detection it raised
 *   2. Sources               feeds (TAXII 2.1, CSV/TXT/JSON lines at an https
 *                            URL, the built-in free feeds with their licenses),
 *                            with a one-click "turn on the free feeds" when none is on
 *   3. Indicators            search, paste a list, remove
 *
 * A feed's credential is write-only: the screen only ever knows whether one is
 * set. Presentation only: the routes check, and actions the person cannot take
 * are disabled with the reason, or left out of a row.
 */

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { ExternalLink, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/base/buttons/button";
import IndicatorLinks from "@/components/common/indicator-links";
import getMessage from "@/constants/messages";
import { alertDetailHref } from "@/lib/investigation/shared";
import {
	ACTIVITY_WINDOWS,
	INDICATOR_TYPES,
	THREAT_INTEL_API,
	THREAT_INTEL_LIMITS,
	type FeedKind,
	type FeedView,
	type IndicatorView,
	type MatchActivity,
	type ThreatIntelActivity,
	type ThreatIntelOverview,
} from "@/lib/security/threat-intel/shared";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
import { sendJson, useJson, type Load } from "./api";
import { AREA, FIELD, LABEL, Loading, Note, Panel, Pill, Stat, TD, TH, when } from "./parts";

type Section = "matches" | "feeds" | "indicators";
type Window = (typeof ACTIVITY_WINDOWS)[number];
const DAY_MS = 86_400_000;

// SHIELD: threat intel in Rules — the tab's ?section= (the old page's ?tab=, which its redirect turns into ?section=)
// scrolls to that part; ?feed= marks one feed's row and scrolls to it. The Rules page reads both and passes them in.

const sectionId = (s: Section) => `threat-intel-${s}`;
export const feedRowId = (id: string) => `threat-intel-feed-${id}`;

/** An action the person may not take: shown disabled, with why. */
function Gated({ allowed, children }: { allowed: boolean; children: (disabled: boolean) => ReactNode }) {
	const m = getMessage();
	if (allowed) return <>{children(false)}</>;
	return (
		<span title={m.TI_NEEDS_MANAGE} className="inline-flex" data-testid="ti-gated">
			{children(true)}
			<span className="sr-only">{m.TI_NEEDS_MANAGE}</span>
		</span>
	);
}

// ------------------------------------------------------------------ seen in your traffic

function Outcome({ blocked }: { blocked: boolean | null }) {
	const m = getMessage();
	if (blocked === null) return <span className="text-xs text-tertiary">{m.TI_NOT_RECORDED}</span>;
	return blocked ? <Pill tone="good">{m.TI_OUTCOME_BLOCKED}</Pill> : <Pill tone="danger">{m.TI_OUTCOME_ALLOWED}</Pill>;
}

function MatchRow({ x }: { x: MatchActivity }) {
	const m = getMessage();
	// SHIELD: workspace isolation — the alert's page is Engineering's; link it only where this workspace may open it.
	const inWorkspace = useWorkspaceHref();
	const detail = x.alertId ? inWorkspace(alertDetailHref(x.alertId)) : null;
	return (
		<tr className="border-t border-border-secondary" data-testid="ti-match-row">
			<td className={TD}>
				<div className="break-all font-mono text-xs text-text-primary">{x.value}</div>
				<div className="mt-0.5 flex flex-wrap items-center gap-2">
					<span className="text-xs text-tertiary">{m.TI_TYPE_LABELS[x.type]}</span>
					<IndicatorLinks value={x.value} />
				</div>
			</td>
			<td className={TD}>{m.TI_FIELD_LABELS[x.field]}</td>
			<td className={TD}>
				{x.involved ? (
					<div className="flex flex-col">
						<span className="break-all text-text-primary">{x.involved}</span>
						{x.involvedKind ? <span className="text-xs text-tertiary">{m.TI_INVOLVED_KIND_LABELS[x.involvedKind]}</span> : null}
					</div>
				) : (
					<span className="text-xs text-tertiary">{m.TI_NOT_RECORDED}</span>
				)}
			</td>
			<td className={TD}>
				<Outcome blocked={x.blocked} />
			</td>
			<td className={TD}>
				<Pill tone={x.confidence >= 80 ? "danger" : x.confidence >= 50 ? "warning" : "neutral"}>{x.confidence}</Pill>
			</td>
			<td className={TD}>{x.source}</td>
			<td className={TD}>{x.count.toLocaleString()}</td>
			<td className={TD}>{when(x.lastAt)}</td>
			<td className={TD}>
				{detail ? (
					<Link href={detail} aria-label={m.TI_OPEN_DETECTION_ARIA(x.value)} className="whitespace-nowrap text-sm font-medium text-brand-secondary hover:underline">
						{m.TI_OPEN_DETECTION}
					</Link>
				) : x.alertId ? (
					<span className="whitespace-nowrap text-xs text-tertiary">{m.TI_DETECTION_RECORDED}</span>
				) : (
					<span className="whitespace-nowrap text-xs text-tertiary">{m.TI_NO_DETECTION}</span>
				)}
			</td>
		</tr>
	);
}

export function SeenInTraffic({ activity, onAddSources }: { activity: Load<ThreatIntelActivity>; onAddSources: () => void }) {
	const m = getMessage();
	const [range, setRange] = useState<Window>(30);
	const data = activity.data;
	const count: Record<Window, number> = { 1: data?.counts.day ?? 0, 7: data?.counts.week ?? 0, 30: data?.counts.month ?? 0 };
	const cutoff = data ? new Date(data.generatedAt).getTime() - range * DAY_MS : 0;
	const rows = data ? data.items.filter((x) => new Date(x.lastAt).getTime() >= cutoff) : [];
	let body: ReactNode;
	if (activity.loading && !data) body = <Loading label={m.PB_LOADING} />;
	else if (activity.error && !data) body = <Note tone="error">{activity.error}</Note>;
	else if (!data) body = null;
	else if (!data.items.length)
		body = (
			<div className="flex flex-col gap-2" data-testid="ti-no-matches">
				<p className="text-sm font-medium text-text-primary">{m.TI_SEEN_NO_MATCHES}</p>
				{data.indicatorsChecked > 0 ? (
					<p className="text-sm text-tertiary">{m.TI_SEEN_CHECKING(data.indicatorsChecked)}</p>
				) : (
					<p className="text-sm text-tertiary">
						{m.TI_SEEN_NOTHING_CHECKED}{" "}
						<button type="button" className="font-medium text-brand-secondary hover:underline" onClick={onAddSources}>
							{m.TI_SOURCES_TITLE}
						</button>
					</p>
				)}
			</div>
		);
	else
		body = (
			<>
				{!rows.length ? (
					<Note>{m.TI_SEEN_NO_MATCHES_WINDOW}</Note>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full min-w-[980px]">
							<thead>
								<tr>
									<th className={TH}>{m.TI_VALUE}</th>
									<th className={TH}>{m.TI_SEEN_IN}</th>
									<th className={TH}>{m.TI_COL_INVOLVED}</th>
									<th className={TH}>{m.TI_COL_OUTCOME}</th>
									<th className={TH}>{m.TI_CONFIDENCE}</th>
									<th className={TH}>{m.TI_SOURCE}</th>
									<th className={TH}>{m.TI_COUNT}</th>
									<th className={TH}>{m.TI_LAST_SEEN}</th>
									<th className={TH}>
										<span className="sr-only">{m.TI_OPEN_DETECTION}</span>
									</th>
								</tr>
							</thead>
							<tbody>
								{rows.map((x) => (
									<MatchRow key={x.id} x={x} />
								))}
							</tbody>
						</table>
					</div>
				)}
				{data.indicatorsChecked > 0 ? <p className="mt-3 text-xs text-tertiary">{m.TI_SEEN_CHECKING(data.indicatorsChecked)}</p> : null}
			</>
		);
	return (
		<section id={sectionId("matches")} aria-labelledby="ti-seen-title" className="flex scroll-mt-4 flex-col gap-3">
			<div>
				<h2 id="ti-seen-title" className="text-base font-semibold text-text-primary">
					{m.TI_SEEN_TITLE}
				</h2>
				<p className="text-sm text-tertiary">{m.TI_SEEN_HELP}</p>
			</div>
			<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
				{ACTIVITY_WINDOWS.map((w) => (
					<Stat
						key={w}
						label={m.TI_SEEN_WINDOW_LABELS[w]}
						value={data ? count[w].toLocaleString() : "–"}
						tone={data && count[w] ? "danger" : "neutral"}
						onClick={data ? () => setRange(w) : undefined}
						active={range === w}
					/>
				))}
			</div>
			<Panel>{body}</Panel>
		</section>
	);
}

// ------------------------------------------------------------------ sources

function FeedForm({ onDone, builtins }: { onDone: () => void; builtins: ThreatIntelOverview["builtins"] }) {
	const m = getMessage();
	const [kind, setKind] = useState<FeedKind>("builtin");
	const [name, setName] = useState("");
	const [url, setUrl] = useState("");
	const [collection, setCollection] = useState(builtins[0]?.key ?? "");
	const [username, setUsername] = useState("");
	const [secret, setSecret] = useState("");
	const [enforce, setEnforce] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const submit = async () => {
		setBusy(true);
		setError(null);
		const credential = kind === "builtin" || (!username && !secret) ? undefined : username ? { username, password: secret } : { apiKey: secret };
		const r = await sendJson("POST", `${THREAT_INTEL_API}/feeds`, { kind, name, url, collection: kind === "builtin" || kind === "taxii" ? collection : "", enforceAtEdge: enforce, ...(credential ? { credential } : {}) });
		setBusy(false);
		if (!r.ok) return setError(r.err);
		setSecret("");
		toast.success(m.TI_FEED_ADDED);
		onDone();
	};
	const builtin = builtins.find((b) => b.key === collection);
	return (
		<div className="flex flex-col gap-3">
			<div className="grid gap-3 sm:grid-cols-2">
				<label className={LABEL}>
					{m.TI_FEED_KIND}
					<select className={FIELD} value={kind} onChange={(e) => setKind(e.target.value as FeedKind)}>
						{(["builtin", "taxii", "csv", "txt", "jsonl"] as FeedKind[]).map((k) => (
							<option key={k} value={k}>
								{m.TI_FEED_KIND_LABELS[k]}
							</option>
						))}
					</select>
				</label>
				<label className={LABEL}>
					{m.TI_FEED_NAME}
					<input className={FIELD} maxLength={THREAT_INTEL_LIMITS.name} value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === "builtin" ? builtin?.name : ""} />
				</label>
				{kind === "builtin" ? (
					<label className={`${LABEL} sm:col-span-2`}>
						{m.TI_BUILTIN}
						<select className={FIELD} value={collection} onChange={(e) => setCollection(e.target.value)}>
							{builtins.map((b) => (
								<option key={b.key} value={b.key}>
									{b.name}
								</option>
							))}
						</select>
						{builtin ? <span className="font-normal text-tertiary">{m.TI_LICENSE(builtin.license)}</span> : null}
					</label>
				) : (
					<>
						<label className={`${LABEL} sm:col-span-2`}>
							{kind === "taxii" ? m.TI_TAXII_ROOT : m.TI_FEED_URL}
							<input className={FIELD} type="url" maxLength={THREAT_INTEL_LIMITS.url} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" />
						</label>
						{kind === "taxii" ? (
							<label className={LABEL}>
								{m.TI_TAXII_COLLECTION}
								<input className={FIELD} value={collection} onChange={(e) => setCollection(e.target.value)} />
							</label>
						) : null}
						<label className={LABEL}>
							{m.TI_USERNAME}
							<input className={FIELD} autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} />
						</label>
						<label className={LABEL}>
							{username ? m.TI_PASSWORD : m.TI_API_KEY}
							<input className={FIELD} type="password" autoComplete="new-password" value={secret} onChange={(e) => setSecret(e.target.value)} />
						</label>
					</>
				)}
				<label className="flex items-center gap-2 text-sm text-text-secondary sm:col-span-2">
					<input type="checkbox" checked={enforce} onChange={(e) => setEnforce(e.target.checked)} />
					{m.TI_ENFORCE_AT_EDGE(THREAT_INTEL_LIMITS.edgeMinConfidence, THREAT_INTEL_LIMITS.edgeEntries)}
				</label>
			</div>
			<p className="text-xs text-tertiary">{m.TI_FETCH_SAFETY}</p>
			{error ? <Note tone="error">{error}</Note> : null}
			<div>
				<Button size="sm" color="primary" isLoading={busy} onPress={submit}>
					{m.TI_ADD_FEED}
				</Button>
			</div>
		</div>
	);
}

const feedBody = (f: FeedView, patch: Partial<FeedView>) => {
	const next = { ...f, ...patch };
	return {
		name: next.name,
		kind: next.kind,
		url: next.url,
		collection: next.collection,
		enabled: next.enabled,
		enforceAtEdge: next.enforceAtEdge,
		defaultConfidence: next.defaultConfidence,
		ttlDays: next.ttlDays,
		refreshMinutes: next.refreshMinutes,
	};
};

/**
 * Turns on every built-in free feed: one already added but off is switched
 * on, one not added yet is added (the routes check policies.manage and the
 * feed limit). Its license is shown before the click.
 */
export async function turnOnFreeFeeds(data: ThreatIntelOverview): Promise<{ on: number; failed: number }> {
	let on = 0;
	let failed = 0;
	for (const b of data.builtins) {
		const existing = data.feeds.find((f) => f.kind === "builtin" && f.collection === b.key);
		if (existing?.enabled) continue;
		const r = existing
			? await sendJson("PUT", `${THREAT_INTEL_API}/feeds/${encodeURIComponent(existing.id)}`, feedBody(existing, { enabled: true }))
			: await sendJson("POST", `${THREAT_INTEL_API}/feeds`, { kind: "builtin", collection: b.key, name: "", url: "", enforceAtEdge: false });
		if (r.ok) on++;
		else failed++;
	}
	return { on, failed };
}

function FreeFeeds({ data, onDone }: { data: ThreatIntelOverview; onDone: () => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const run = async () => {
		setBusy(true);
		const { on, failed } = await turnOnFreeFeeds(data);
		setBusy(false);
		if (on) toast.success(m.TI_FREE_FEEDS_DONE(on));
		if (failed) toast.error(m.TI_FREE_FEEDS_FAILED(failed));
		onDone();
	};
	return (
		<div className="mb-4 flex flex-col gap-3 rounded-lg bg-bg-secondary p-4" data-testid="ti-free-feeds">
			<p className="text-sm font-semibold text-text-primary">{m.TI_FREE_FEEDS_TITLE}</p>
			<p className="text-sm text-tertiary">{m.TI_FREE_FEEDS_BODY}</p>
			<ul className="flex flex-col gap-1 text-sm">
				{data.builtins.map((b) => (
					<li key={b.key} className="flex flex-col">
						<span className="text-text-primary">{b.name}</span>
						<span className="text-xs text-tertiary">
							{m.TI_LICENSE(b.license)}{" "}
							<a href={b.termsUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" className="inline-flex items-center gap-0.5 text-brand-secondary hover:underline">
								{m.TI_FREE_FEEDS_TERMS}
								<ExternalLink className="h-3 w-3" aria-hidden />
							</a>
						</span>
					</li>
				))}
			</ul>
			<div>
				<Gated allowed={data.canManage}>
					{(disabled) => (
						<Button size="md" color="primary" isLoading={busy} isDisabled={disabled} onPress={run}>
							{m.TI_FREE_FEEDS_ACTION}
						</Button>
					)}
				</Gated>
			</div>
		</div>
	);
}

function Sources({ data, reload, marked }: { data: ThreatIntelOverview; reload: () => void; marked?: string | null }) {
	const m = getMessage();
	const [adding, setAdding] = useState(false);
	const refresh = async (f: FeedView) => {
		const r = await sendJson<{ status: string; written?: number; code?: string }>("POST", `${THREAT_INTEL_API}/feeds/${encodeURIComponent(f.id)}/refresh`);
		if (!r.ok) toast.error(r.body && typeof r.body.code === "string" ? m.TI_FETCH_ERRORS(r.body.code) : r.err);
		else toast.success(m.TI_REFRESHED(r.body.written ?? 0));
		reload();
	};
	const toggle = async (f: FeedView, patch: Partial<FeedView>) => {
		const r = await sendJson("PUT", `${THREAT_INTEL_API}/feeds/${encodeURIComponent(f.id)}`, feedBody(f, patch));
		if (!r.ok) toast.error(r.err);
		reload();
	};
	const remove = async (f: FeedView) => {
		if (!window.confirm(m.TI_DELETE_FEED_CONFIRM(f.name))) return;
		const r = await sendJson("DELETE", `${THREAT_INTEL_API}/feeds/${encodeURIComponent(f.id)}`);
		if (!r.ok) toast.error(r.err);
		reload();
	};
	const anyOn = data.feeds.some((f) => f.enabled);
	return (
		<section id={sectionId("feeds")} aria-labelledby="ti-sources-title" className="flex scroll-mt-4 flex-col gap-3">
			<div>
				<h2 id="ti-sources-title" className="text-base font-semibold text-text-primary">
					{m.TI_SOURCES_TITLE}
				</h2>
				<p className="text-sm text-tertiary">{m.TI_SOURCES_HELP}</p>
			</div>
			<Panel
				title={m.TI_TAB_FEEDS}
				actions={
					<Gated allowed={data.canManage}>
						{(disabled) => (
							<Button size="sm" color={adding ? "secondary" : "primary"} isDisabled={disabled} onPress={() => setAdding(!adding)}>
								{adding ? m.PB_CANCEL : m.TI_ADD_FEED}
							</Button>
						)}
					</Gated>
				}
			>
				{!anyOn && data.builtins.length ? <FreeFeeds data={data} onDone={reload} /> : null}
				{adding && data.canManage ? (
					<div className="mb-4">
						<FeedForm
							builtins={data.builtins}
							onDone={() => {
								setAdding(false);
								reload();
							}}
						/>
					</div>
				) : null}
				{!data.feeds.length ? (
					<Note>{data.canManage ? m.TI_NO_FEEDS : m.TI_NO_FEEDS_READ_ONLY}</Note>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full min-w-[820px]">
							<thead>
								<tr>
									<th className={TH}>{m.TI_FEED_NAME}</th>
									<th className={TH}>{m.TI_COL_ON}</th>
									<th className={TH}>{m.TI_COL_INDICATORS}</th>
									<th className={TH}>{m.TI_COL_UPDATED}</th>
									<th className={TH}>{m.TI_COL_EDGE}</th>
									<th className={TH}>
										<span className="sr-only">{m.PB_COL_ACTIONS}</span>
									</th>
								</tr>
							</thead>
							<tbody>
								{data.feeds.map((f) => (
									<tr
										key={f.id}
										id={feedRowId(f.id)}
										aria-current={marked === f.id ? "true" : undefined}
										className={`scroll-mt-4 border-t border-border-secondary ${marked === f.id ? "bg-bg-brand-primary ring-2 ring-inset ring-border-brand" : ""}`}
									>
										<td className={TD}>
											<div className="font-medium text-text-primary">{f.name}</div>
											<div className="text-xs text-tertiary">{m.TI_FEED_KIND_LABELS[f.kind]}</div>
											<div className="break-all text-xs text-tertiary">{f.url}</div>
											{f.license ? <div className="text-xs text-tertiary">{m.TI_LICENSE(f.license)}</div> : null}
											{f.hasCredential ? <Pill>{m.TI_HAS_CREDENTIAL}</Pill> : null}
										</td>
										<td className={TD}>
											<Pill tone={f.enabled ? "good" : "neutral"}>{f.enabled ? m.TI_FEED_ON : m.TI_FEED_OFF}</Pill>
										</td>
										<td className={TD}>{f.indicatorCount.toLocaleString()}</td>
										<td className={TD}>
											<div className="flex flex-col gap-1">
												<Pill tone={f.lastStatus === "ok" ? "good" : f.lastStatus === "failed" ? "danger" : "neutral"}>{m.TI_STATUS_LABELS[f.lastStatus] ?? f.lastStatus}</Pill>
												{f.lastFetchedAt ? <span className="text-xs text-tertiary">{when(f.lastFetchedAt)}</span> : null}
												{f.lastError ? <span className="text-xs text-error-primary">{m.TI_FETCH_ERRORS(f.lastError)}</span> : null}
											</div>
										</td>
										<td className={TD}>
											<span title={data.canManage ? undefined : m.TI_NEEDS_MANAGE}>
												<input type="checkbox" aria-label={m.TI_COL_EDGE} checked={f.enforceAtEdge} disabled={!data.canManage} onChange={(e) => toggle(f, { enforceAtEdge: e.target.checked })} />
											</span>
										</td>
										<td className={TD}>
											{data.canManage ? (
												<span className="flex gap-1">
													<Button size="xs" color="tertiary" iconLeading={RefreshCw} onPress={() => refresh(f)}>
														{m.TI_REFRESH}
													</Button>
													<Button size="xs" color="tertiary" onPress={() => toggle(f, { enabled: !f.enabled })}>
														{f.enabled ? m.TI_DISABLE : m.TI_ENABLE}
													</Button>
													<Button size="xs" color="tertiary-destructive" iconLeading={Trash2} aria-label={m.PB_DELETE} onPress={() => remove(f)} />
												</span>
											) : null}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</Panel>
		</section>
	);
}

// ------------------------------------------------------------------ indicators

/** SHIELD: drill-down — what a tile narrowed the list to (manual, expiring soon, on Edge's deny list). */
export type IndicatorPreset = { source?: "manual"; expiring?: boolean; edge?: boolean };

function Indicators({ canManage, preset = {}, onClearPreset }: { canManage: boolean; preset?: IndicatorPreset; onClearPreset?: () => void }) {
	const m = getMessage();
	const [q, setQ] = useState("");
	const [type, setType] = useState("");
	const [applied, setApplied] = useState({ q: "", type: "" });
	const params = new URLSearchParams({
		...(applied.q ? { q: applied.q } : {}),
		...(applied.type ? { type: applied.type } : {}),
		...(preset.source ? { source: preset.source } : {}),
		...(preset.expiring ? { expiring: "1" } : {}),
		...(preset.edge ? { edge: "1" } : {}),
	}).toString();
	const list = useJson<{ items: IndicatorView[] }>(`${THREAT_INTEL_API}/indicators${params ? `?${params}` : ""}`);
	const [adding, setAdding] = useState(false);
	const [paste, setPaste] = useState("");
	const [confidence, setConfidence] = useState(75);
	const [expires, setExpires] = useState(30);
	const [busy, setBusy] = useState(false);
	const add = async () => {
		setBusy(true);
		const r = await sendJson<{ added: number; rejected: string[] }>("POST", `${THREAT_INTEL_API}/indicators`, { values: paste, confidence, expiresInDays: expires });
		setBusy(false);
		if (!r.ok) return toast.error(r.err);
		toast.success(m.TI_ADDED(r.body.added, r.body.rejected.length));
		setPaste("");
		list.reload();
	};
	const remove = async (i: IndicatorView) => {
		const r = await sendJson("DELETE", `${THREAT_INTEL_API}/indicators/${encodeURIComponent(i.id)}`);
		if (!r.ok) return toast.error(r.err);
		list.reload();
	};
	return (
		<div className="flex flex-col gap-4">
			{adding && canManage ? (
				<Panel title={m.TI_ADD_MANUAL} actions={<Button size="sm" color="secondary" onPress={() => setAdding(false)}>{m.PB_CANCEL}</Button>}>
					<div className="flex flex-col gap-3">
						<label className={LABEL}>
							{m.TI_PASTE}
							<textarea className={AREA} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={m.TI_PASTE_HINT} />
						</label>
						<div className="flex flex-wrap items-end gap-3">
							<label className={LABEL}>
								{m.TI_CONFIDENCE}
								<input className={FIELD} type="number" min={0} max={100} value={confidence} onChange={(e) => setConfidence(Number(e.target.value))} />
							</label>
							<label className={LABEL}>
								{m.TI_EXPIRES_DAYS}
								<input className={FIELD} type="number" min={1} max={THREAT_INTEL_LIMITS.maxTtlDays} value={expires} onChange={(e) => setExpires(Number(e.target.value))} />
							</label>
							<Button size="sm" color="primary" isLoading={busy} isDisabled={!paste.trim()} onPress={add}>
								{m.TI_ADD}
							</Button>
						</div>
					</div>
				</Panel>
			) : null}
			<Panel
				title={m.TI_TAB_INDICATORS}
				actions={
					adding ? null : (
						<Gated allowed={canManage}>
							{(disabled) => (
								<Button size="sm" color="secondary" isDisabled={disabled} onPress={() => setAdding(true)}>
									{m.TI_ADD_MANUAL}
								</Button>
							)}
						</Gated>
					)
				}
			>
				<form
					className="mb-3 flex flex-wrap items-end gap-2"
					onSubmit={(e) => {
						e.preventDefault();
						setApplied({ q: q.trim(), type });
					}}
				>
					<label className={LABEL}>
						{m.TI_SEARCH}
						<input className={FIELD} value={q} maxLength={200} onChange={(e) => setQ(e.target.value)} />
					</label>
					<label className={LABEL}>
						{m.TI_TYPE}
						<select className={FIELD} value={type} onChange={(e) => setType(e.target.value)}>
							<option value="">{m.TI_ANY_TYPE}</option>
							{INDICATOR_TYPES.map((t) => (
								<option key={t} value={t}>
									{m.TI_TYPE_LABELS[t]}
								</option>
							))}
						</select>
					</label>
					<Button size="sm" color="secondary" type="submit">
						{m.TI_SEARCH}
					</Button>
					{onClearPreset && (preset.source || preset.expiring || preset.edge) ? (
						<Button size="sm" color="tertiary" onPress={onClearPreset}>
							{m.DRILL_CLEAR_NAMED(preset.source ? m.TI_STAT_MANUAL : preset.expiring ? m.TI_STAT_EXPIRING : m.TI_STAT_EDGE)}
						</Button>
					) : null}
				</form>
				{list.loading && !list.data ? (
					<Loading label={m.PB_LOADING} />
				) : list.error ? (
					<Note tone="error">{list.error}</Note>
				) : !list.data?.items.length ? (
					<Note>{m.TI_NO_INDICATORS}</Note>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full min-w-[640px]">
							<thead>
								<tr>
									<th className={TH}>{m.TI_TYPE}</th>
									<th className={TH}>{m.TI_VALUE}</th>
									<th className={TH}>{m.TI_CONFIDENCE}</th>
									<th className={TH}>{m.TI_SOURCE}</th>
									<th className={TH}>{m.TI_EXPIRES}</th>
									<th className={TH}>
										<span className="sr-only">{m.PB_COL_ACTIONS}</span>
									</th>
								</tr>
							</thead>
							<tbody>
								{list.data.items.map((i) => (
									<tr key={i.id} className="border-t border-border-secondary">
										<td className={TD}>{m.TI_TYPE_LABELS[i.type]}</td>
										<td className={`${TD} break-all font-mono text-xs`}>{i.value}</td>
										<td className={TD}>{i.confidence}</td>
										<td className={TD}>{i.source}</td>
										<td className={TD}>{i.expiresAt ? when(i.expiresAt) : m.TI_NEVER_EXPIRES}</td>
										<td className={TD}>{canManage ? <Button size="xs" color="tertiary-destructive" iconLeading={Trash2} aria-label={m.PB_DELETE} onPress={() => remove(i)} /> : null}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</Panel>
		</div>
	);
}

function IndicatorsSection({ data }: { data: ThreatIntelOverview }) {
	const m = getMessage();
	const [preset, setPreset] = useState<IndicatorPreset>({});
	const none = !preset.source && !preset.expiring && !preset.edge;
	return (
		<section id={sectionId("indicators")} aria-labelledby="ti-indicators-title" className="flex scroll-mt-4 flex-col gap-3">
			<div>
				<h2 id="ti-indicators-title" className="text-base font-semibold text-text-primary">
					{m.TI_TAB_INDICATORS}
				</h2>
				<p className="text-sm text-tertiary">{m.TI_INDICATORS_HELP}</p>
			</div>
			<div className="grid grid-cols-2 gap-3 md:grid-cols-4">
				<Stat label={m.TI_STAT_INDICATORS} value={data.counts.indicators.toLocaleString()} onClick={() => setPreset({})} active={none} />
				<Stat label={m.TI_STAT_MANUAL} value={data.counts.manual.toLocaleString()} onClick={() => setPreset({ source: "manual" })} active={!!preset.source} />
				<Stat label={m.TI_STAT_EXPIRING} value={data.counts.expiringSoon.toLocaleString()} tone={data.counts.expiringSoon ? "warning" : "neutral"} onClick={() => setPreset({ expiring: true })} active={!!preset.expiring} />
				<Stat label={m.TI_STAT_EDGE} value={data.counts.edgeEntries.toLocaleString()} tone="info" onClick={() => setPreset({ edge: true })} active={!!preset.edge} />
			</div>
			<Indicators canManage={data.canManage} preset={preset} onClearPreset={() => setPreset({})} />
		</section>
	);
}

// ------------------------------------------------------------------ page

export default function ThreatIntel({ section = null, feed = null }: { section?: Section | null; feed?: string | null }) {
	const m = getMessage();
	const overview = useJson<ThreatIntelOverview>(THREAT_INTEL_API);
	const activity = useJson<ThreatIntelActivity>(`${THREAT_INTEL_API}/matches`);
	const ready = !!overview.data;
	// A marked feed that is not listed (deleted, or another environment's) leaves the scroll at its section.
	const markedFeed = feed && overview.data?.feeds.some((f) => f.id === feed) ? feed : null;
	useEffect(() => {
		if (!ready) return;
		const target = markedFeed ? document.getElementById(feedRowId(markedFeed)) : section ? document.getElementById(sectionId(section)) : null;
		target?.scrollIntoView?.({ block: "start" });
	}, [ready, section, markedFeed]);
	const scrollTo = (s: Section) => document.getElementById(sectionId(s))?.scrollIntoView?.({ behavior: "smooth", block: "start" });
	if (overview.loading && !overview.data) return <Loading label={m.PB_LOADING} />;
	if (overview.denied) return <Note>{overview.error ?? m.PB_DENIED}</Note>;
	if (overview.error && !overview.data) return <Note tone="error">{overview.error}</Note>;
	const data = overview.data;
	if (!data) return null;
	const reloadAll = () => {
		overview.reload();
		activity.reload();
	};
	return (
		<div className="flex flex-col gap-8">
			<nav aria-label={m.TI_SECTIONS_NAV} className="flex flex-wrap gap-1">
				{(
					[
						["matches", m.TI_SEEN_TITLE],
						["feeds", m.TI_SOURCES_TITLE],
						["indicators", m.TI_TAB_INDICATORS],
					] as const
				).map(([s, label]) => (
					<Button key={s} size="sm" color="tertiary" onPress={() => scrollTo(s)}>
						{label}
					</Button>
				))}
			</nav>
			<SeenInTraffic activity={activity} onAddSources={() => scrollTo("feeds")} />
			<Sources data={data} reload={reloadAll} marked={markedFeed} />
			<IndicatorsSection data={data} />
		</div>
	);
}
