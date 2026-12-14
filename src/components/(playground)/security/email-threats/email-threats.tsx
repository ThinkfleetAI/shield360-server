"use client";

/**
 * SHIELD: email safety screen — Security → Detect → Email safety, taken apart
 * until nothing is left to open: the counts (each sets a filter), the
 * campaigns (each filters the list to its emails), every kept email (its
 * sender, recipient, campaign and hosts each filter again), and one email
 * down to its raw record: why, the link analysis, attachments, its campaign,
 * the case it opened, the subject and sender when kept and allowed, and the
 * stored record. The level and filters live in the URL, so Back and a shared
 * link return to them. Presentation only: the routes authorize, scope to the
 * current environment, bound their reads and mask people.
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import { caseHref } from "@/lib/platform/cases/types";
import { EMAIL_THREATS_API } from "@/lib/security/email-safety/types";
import type { EmailThreatDetail, EmailThreatList, ThreatRowView } from "@/lib/security/email-safety/threats";
import { cx } from "@/utils/cx";
import { sendJson, useJson } from "../automation/api";
// SHIELD: email connectors — acting on kept emails and campaigns.
import type { CampaignAction, ThreatAction } from "@/lib/security/email-safety/connectors/types";
import { Loading, Note, Panel, Pill, SURFACE, TD, TH, when, type Tone } from "../automation/parts";

// ---------- the level, in the URL ----------

export const FILTER_KEYS = ["days", "verdict", "status", "source", "campaign", "sender", "recipient", "host", "id"] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];
export type EmailDrill = Partial<Record<FilterKey, string>>;

export function parseEmailDrill(search: string): EmailDrill {
	const p = new URLSearchParams(search);
	const d: EmailDrill = {};
	for (const k of FILTER_KEYS) {
		const v = p.get(k);
		if (v && v.length <= 253) d[k] = v;
	}
	return d;
}

export function emailDrillSearch(d: EmailDrill, omit: FilterKey[] = []): string {
	const p = new URLSearchParams();
	for (const k of FILTER_KEYS) if (d[k] && !omit.includes(k)) p.set(k, d[k] as string);
	const s = p.toString();
	return s ? `?${s}` : "";
}

function useEmailDrill(): [EmailDrill, (next: EmailDrill) => void] {
	const [drill, setDrill] = useState<EmailDrill>(() => (typeof window === "undefined" ? {} : parseEmailDrill(window.location.search)));
	useEffect(() => {
		const onPop = () => setDrill(parseEmailDrill(window.location.search));
		window.addEventListener("popstate", onPop);
		return () => window.removeEventListener("popstate", onPop);
	}, []);
	const go = useCallback((next: EmailDrill) => {
		setDrill(next);
		if (typeof window !== "undefined") window.history.pushState(null, "", `${window.location.pathname}${emailDrillSearch(next)}`);
	}, []);
	return [drill, go];
}

// ---------- small pieces ----------

const VERDICT_TONE: Record<string, Tone> = { likely_social_engineering: "danger", suspicious: "warning", safe: "good" };
const SEVERITY_TONE: Record<string, Tone> = { critical: "danger", high: "danger", medium: "warning", low: "neutral", info: "neutral" };
const LINK = "text-left text-sm font-medium text-brand-secondary hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-border-brand rounded";
const CHIP = "rounded-md bg-bg-secondary px-1.5 py-0.5 font-mono text-xs text-brand-secondary hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-border-brand";

function Verdict({ value }: { value: string }) {
	const m = getMessage();
	return <Pill tone={VERDICT_TONE[value] ?? "neutral"}>{m.EMT_VERDICTS[value] ?? value}</Pill>;
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
	return (
		<section className="flex flex-col gap-2">
			<h3 className="text-xs font-semibold uppercase tracking-wide text-tertiary">{title}</h3>
			{hint ? <p className="text-xs text-tertiary">{hint}</p> : null}
			{children}
		</section>
	);
}

function Tile({ label, value, tone = "neutral", onPress, active }: { label: string; value: number; tone?: Tone; onPress: () => void; active?: boolean }) {
	const text: Record<Tone, string> = { neutral: "text-text-primary", good: "text-success-primary", warning: "text-warning-primary", danger: "text-error-primary", info: "text-brand-secondary" };
	return (
		<button type="button" onClick={onPress} aria-pressed={active} className={cx(SURFACE, "flex flex-col gap-1 px-4 py-3 text-left hover:ring-border-brand focus:outline-none focus-visible:ring-2 focus-visible:ring-border-brand", active && "ring-2 ring-border-brand")}>
			<span className="text-xs font-medium text-tertiary">{label}</span>
			<span className={cx("text-xl font-semibold", text[tone])}>{value}</span>
		</button>
	);
}

function Crumbs({ crumbs }: { crumbs: { label: string; onPress?: () => void }[] }) {
	const m = getMessage();
	return (
		<nav aria-label={m.EMT_BREADCRUMBS} className="flex flex-wrap items-center gap-1 text-sm">
			{crumbs.map((c, i) => (
				<span key={`${i}-${c.label}`} className="flex items-center gap-1">
					{i > 0 ? <ChevronRight className="h-3.5 w-3.5 text-quaternary" aria-hidden /> : null}
					{c.onPress && i < crumbs.length - 1 ? (
						<button type="button" onClick={c.onPress} className="text-brand-secondary hover:underline">
							{c.label}
						</button>
					) : (
						<span className="break-all font-medium text-text-primary" aria-current={i === crumbs.length - 1 ? "page" : undefined}>
							{c.label}
						</span>
					)}
				</span>
			))}
		</nav>
	);
}

// ---------- the page ----------

export default function EmailThreats() {
	const m = getMessage();
	const [drill, go] = useEmailDrill();
	const set = (patch: EmailDrill) => go({ ...drill, ...patch, id: patch.id });

	const filterLabels: { key: FilterKey; label: string }[] = (["verdict", "status", "source", "campaign", "sender", "recipient", "host"] as FilterKey[])
		.filter((k) => drill[k])
		.map((k) => ({ key: k, label: m.EMT_FILTER_CHIP(k, k === "verdict" ? (m.EMT_VERDICTS[drill[k]!] ?? drill[k]!) : k === "source" ? (m.EMT_SOURCES[drill[k]!] ?? drill[k]!) : k === "status" ? (m.EMT_STATUSES[drill[k]!] ?? drill[k]!) : drill[k]!) }));

	const crumbs: { label: string; onPress?: () => void }[] = [{ label: m.EMT_TITLE, onPress: () => go(drill.days ? { days: drill.days } : {}) }];
	if (filterLabels.length) crumbs.push({ label: filterLabels.map((f) => f.label).join(" · "), onPress: () => set({ id: undefined }) });
	if (drill.id) crumbs.push({ label: m.EMT_EMAIL_CRUMB(drill.id.slice(0, 8)) });

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-2">
				<Crumbs crumbs={crumbs} />
				<div className="ml-auto flex flex-wrap items-center gap-1" role="group" aria-label={m.EMT_WINDOW}>
					{[1, 7, 30, 90].map((d) => (
						<Button key={d} size="sm" color={(drill.days ?? "7") === String(d) ? "primary" : "secondary"} onPress={() => go({ ...drill, days: String(d) })}>
							{m.EMT_DAYS(d)}
						</Button>
					))}
				</div>
			</div>
			{filterLabels.length ? (
				<div className="flex flex-wrap items-center gap-2">
					{filterLabels.map((f) => (
						<Button key={f.key} size="sm" color="secondary" onPress={() => go({ ...drill, [f.key]: undefined })} aria-label={m.EMT_REMOVE_FILTER(f.label)}>
							{`${f.label} ×`}
						</Button>
					))}
				</div>
			) : null}
			{drill.id ? <ThreatDetail id={drill.id} set={set} back={() => set({ id: undefined })} /> : <ThreatList drill={drill} set={set} />}
		</div>
	);
}

// ---------- the list ----------

function ThreatList({ drill, set }: { drill: EmailDrill; set: (p: EmailDrill) => void }) {
	const m = getMessage();
	const url = `${EMAIL_THREATS_API}${emailDrillSearch(drill, ["id"])}`;
	const view = useJson<EmailThreatList & { canAct?: boolean }>(url);
	if (view.loading && !view.data) return <Loading label={m.EMT_LOADING} />;
	if (view.error && !view.data) return <Note tone="error">{view.error}</Note>;
	const data = view.data;
	if (!data) return null;
	const s = data.summary;
	return (
		<div className="flex flex-col gap-4">
			<div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
				<Tile label={m.EMT_STAT_TOTAL} value={s.total} onPress={() => set({ verdict: undefined, source: undefined, status: undefined })} />
				<Tile label={m.EMT_STAT_LIKELY} value={s.likely} tone="danger" active={drill.verdict === "likely_social_engineering"} onPress={() => set({ verdict: "likely_social_engineering" })} />
				<Tile label={m.EMT_STAT_REPORTED} value={s.reported} tone="info" active={drill.source === "addin_report"} onPress={() => set({ source: "addin_report" })} />
				<Tile label={m.EMT_STAT_DETECTED} value={s.detected} active={drill.source === "addin_check"} onPress={() => set({ source: "addin_check" })} />
				<Tile label={m.ECN_STAT_CONNECTOR} value={s.connector ?? 0} active={drill.source === "connector"} onPress={() => set({ source: "connector" })} />
				<Tile label={m.EMT_STAT_QUARANTINED} value={s.quarantined} tone="warning" active={drill.status === "quarantined"} onPress={() => set({ status: "quarantined" })} />
				<Tile label={m.EMT_STAT_CAMPAIGNS} value={s.campaigns} onPress={() => document.getElementById("email-campaigns")?.scrollIntoView({ behavior: "smooth" })} />
			</div>
			{data.partial ? <Note>{m.EMT_PARTIAL}</Note> : null}
			{drill.campaign && data.canAct ? <CampaignActions campaign={drill.campaign} reload={view.reload} /> : null}

			<div id="email-campaigns">
				<Panel title={m.EMT_CAMPAIGNS_TITLE}>
					<p className="mb-2 text-xs text-tertiary">{m.EMT_CAMPAIGNS_HINT}</p>
					{data.campaigns.length === 0 ? (
						<Note>{m.EMT_CAMPAIGNS_EMPTY}</Note>
					) : (
						<div className="overflow-x-auto">
							<table className="w-full min-w-[640px]">
								<thead>
									<tr>
										<th className={TH}>{m.EMT_COL_CAMPAIGN}</th>
										<th className={TH}>{m.EMT_COL_VERDICT}</th>
										<th className={TH}>{m.EMT_COL_EMAILS}</th>
										<th className={TH}>{m.EMT_COL_RECIPIENTS}</th>
										<th className={TH}>{m.EMT_COL_TACTIC}</th>
										<th className={TH}>{m.EMT_COL_WHEN}</th>
									</tr>
								</thead>
								<tbody>
									{data.campaigns.map((c) => (
										<tr key={c.key} className="border-t border-border-secondary">
											<td className={TD}>
												<button type="button" className={LINK} onClick={() => set({ campaign: c.key })}>
													{c.label}
												</button>
												{c.hosts.length > 1 ? <div className="text-xs text-tertiary">{c.hosts.slice(1).join(", ")}</div> : null}
											</td>
											<td className={TD}>
												<Verdict value={c.verdict} />
											</td>
											<td className={TD}>
												<button type="button" className={LINK} onClick={() => set({ campaign: c.key })} aria-label={m.EMT_OPEN_CAMPAIGN(c.label)}>
													{c.emails}
												</button>
											</td>
											<td className={TD}>{c.recipients}</td>
											<td className={TD}>{c.tactic ? (m.EMT_TACTICS[c.tactic] ?? c.tactic) : "—"}</td>
											<td className={TD}>{m.EMT_RANGE(when(c.firstAt), when(c.lastAt))}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</Panel>
			</div>

			<Panel title={m.EMT_LIST_TITLE(data.matched, data.threats.length)}>
				{data.threats.length === 0 ? (
					<Note>{m.EMT_LIST_EMPTY}</Note>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full min-w-[880px]">
							<thead>
								<tr>
									<th className={TH}>{m.EMT_COL_WHEN}</th>
									<th className={TH}>{m.EMT_COL_VERDICT}</th>
									<th className={TH}>{m.EMT_COL_WHY}</th>
									<th className={TH}>{m.EMT_COL_SOURCE}</th>
									<th className={TH}>{m.EMT_COL_SENDER}</th>
									<th className={TH}>{m.EMT_COL_RECIPIENT}</th>
									<th className={TH}>{m.EMT_COL_STATUS}</th>
									<th className={TH}>{m.EMT_COL_CASE}</th>
								</tr>
							</thead>
							<tbody>
								{data.threats.map((t) => (
									<ThreatRow key={t.id} t={t} set={set} />
								))}
							</tbody>
						</table>
					</div>
				)}
			</Panel>
		</div>
	);
}

// ---------- acting (connectors) ----------

/** The campaign the list is filtered to: quarantine or release all, or block its sender domains. The route checks collector.manage and the opt-in. */
function CampaignActions({ campaign, reload }: { campaign: string; reload: () => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState<CampaignAction | null>(null);
	const [note, setNote] = useState<{ tone: "error" | "info"; text: string } | null>(null);
	const run = async (action: CampaignAction) => {
		if (!window.confirm(m.ECN_CAMPAIGN_CONFIRM[action])) return;
		setBusy(action);
		const res = await sendJson<{ done: number; failed: number; skipped: number; domains: string[] }>("POST", `${EMAIL_THREATS_API}/campaigns/${encodeURIComponent(campaign)}/actions`, { action });
		setBusy(null);
		if (!res.ok) return setNote({ tone: "error", text: res.err });
		setNote({ tone: "info", text: action === "block_domain" ? m.ECN_BLOCKED_DONE(res.body.domains) : m.ECN_CAMPAIGN_DONE(res.body.done, res.body.failed, res.body.skipped) });
		reload();
	};
	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-wrap items-center gap-2">
				{(["quarantine", "release", "block_domain"] as CampaignAction[]).map((a) => (
					<Button key={a} size="sm" color="secondary" isDisabled={!!busy} onPress={() => run(a)}>
						{a === "quarantine" ? m.ECN_CAMPAIGN_QUARANTINE : a === "release" ? m.ECN_CAMPAIGN_RELEASE : m.ECN_CAMPAIGN_BLOCK}
					</Button>
				))}
			</div>
			{note ? <Note tone={note.tone === "error" ? "error" : undefined}>{note.text}</Note> : null}
		</div>
	);
}

/** One kept email: quarantine, release, tag or mark safe. Only what applies is offered; the route decides. */
function ThreatActions({ d, reload }: { d: DetailBody; reload: () => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState<ThreatAction | null>(null);
	const [note, setNote] = useState<{ tone: "error" | "info"; text: string } | null>(null);
	const t = d.threat;
	const fromConnector = !!d.connector?.present;
	const quarantined = t.status === "quarantined";
	const offered: ThreatAction[] = [
		...(fromConnector && !quarantined ? (["quarantine"] as ThreatAction[]) : []),
		...(fromConnector && quarantined ? (["release"] as ThreatAction[]) : []),
		...(fromConnector && t.connectorAction !== "tagged" && !quarantined ? (["tag"] as ThreatAction[]) : []),
		...(t.status !== "marked_safe" ? (["mark_safe"] as ThreatAction[]) : []),
	];
	const run = async (action: ThreatAction) => {
		setBusy(action);
		const res = await sendJson("POST", `${EMAIL_THREATS_API}/${encodeURIComponent(t.id)}/actions`, { action });
		setBusy(null);
		if (!res.ok) return setNote({ tone: "error", text: res.err });
		setNote({ tone: "info", text: m.ECN_ACTION_DONE[action] });
		reload();
	};
	return (
		<Section title={m.ECN_ACTIONS}>
			{d.connector ? <p className="text-sm text-text-secondary">{d.connector.present ? m.ECN_CONNECTOR_LINE(m.ECN_PROVIDERS[d.connector.provider as "microsoft" | "google"] ?? d.connector.provider ?? "", d.connector.action ? (m.ECN_CONNECTOR_ACTIONS[d.connector.action] ?? d.connector.action) : null) : m.ECN_CONNECTOR_GONE}</p> : null}
			<div className="flex flex-wrap gap-2">
				{offered.map((a) => (
					<Button key={a} size="sm" color={a === "quarantine" ? "primary" : "secondary"} isDisabled={!!busy} onPress={() => run(a)}>
						{m.ECN_ACTION_LABELS[a]}
					</Button>
				))}
			</div>
			{note ? <Note tone={note.tone === "error" ? "error" : undefined}>{note.text}</Note> : null}
		</Section>
	);
}

function ThreatRow({ t, set }: { t: ThreatRowView; set: (p: EmailDrill) => void }) {
	const m = getMessage();
	return (
		<tr className="border-t border-border-secondary">
			<td className={TD}>
				<button type="button" className={LINK} onClick={() => set({ id: t.id })}>
					{when(t.createdAt)}
				</button>
			</td>
			<td className={TD}>
				<button type="button" onClick={() => set({ verdict: t.verdict })} aria-label={m.EMT_FILTER_BY(m.EMT_VERDICTS[t.verdict] ?? t.verdict)}>
					<Verdict value={t.verdict} />
				</button>
			</td>
			<td className={TD}>
				<button type="button" className={LINK} onClick={() => set({ id: t.id })}>
					{t.headline || m.EMT_NO_HEADLINE}
				</button>
				<div className="mt-1 flex flex-wrap gap-1">
					{t.indicators.hosts.slice(0, 3).map((h) => (
						<button key={h} type="button" className={CHIP} onClick={() => set({ host: h })} aria-label={m.EMT_FILTER_BY(h)}>
							{h}
						</button>
					))}
				</div>
			</td>
			<td className={TD}>
				<button type="button" className={LINK} onClick={() => set({ source: t.source })}>
					{m.EMT_SOURCES[t.source] ?? t.source}
				</button>
			</td>
			<td className={TD}>
				{t.sender ? (
					<button type="button" className={CHIP} onClick={() => set({ sender: t.sender! })} aria-label={m.EMT_FILTER_BY(t.sender)}>
						{t.sender}
					</button>
				) : (
					"—"
				)}
			</td>
			<td className={TD}>
				{t.recipient ? (
					<button type="button" className={CHIP} onClick={() => set({ recipient: t.recipient! })} aria-label={m.EMT_FILTER_BY(t.recipient)}>
						{t.recipient}
					</button>
				) : (
					"—"
				)}
			</td>
			<td className={TD}>
				<button type="button" className={LINK} onClick={() => set({ status: t.status })}>
					{m.EMT_STATUSES[t.status] ?? t.status}
				</button>
			</td>
			<td className={TD}>
				{t.caseId ? (
					<Link href={caseHref(t.caseId)} className={LINK}>
						{m.EMT_OPEN_CASE}
					</Link>
				) : (
					<span className="text-xs text-tertiary">{m.EMT_NO_CASE}</span>
				)}
			</td>
		</tr>
	);
}

// ---------- one email ----------

type DetailBody = EmailThreatDetail & { canReveal: boolean; canAct?: boolean };

function ThreatDetail({ id, set, back }: { id: string; set: (p: EmailDrill) => void; back: () => void }) {
	const m = getMessage();
	const [reveal, setReveal] = useState(false);
	const view = useJson<DetailBody>(`${EMAIL_THREATS_API}/${encodeURIComponent(id)}${reveal ? "?reveal=1" : ""}`);
	const d = view.data;
	const backButton = (
		<Button size="sm" color="secondary" onPress={back}>
			{m.EMT_BACK}
		</Button>
	);
	if (view.loading && !d) return <Loading label={m.EMT_LOADING} />;
	if (view.error && !d) return <Note tone="error">{view.error}</Note>;
	if (!d) return null;
	const t = d.threat;
	return (
		<Panel
			title={
				<span className="flex flex-wrap items-center gap-2">
					<Verdict value={t.verdict} />
					<span>{m.EMT_SCORE(t.score)}</span>
				</span>
			}
			actions={backButton}
		>
			<div className="flex flex-col gap-6">
				{d.canAct ? <ThreatActions d={d} reload={view.reload} /> : null}
				<Section title={m.EMT_WHY}>
					<p className="text-sm text-text-primary">{t.headline || m.EMT_NO_HEADLINE}</p>
					<p className="text-xs text-tertiary">{m.EMT_WHY_CONTEXT(m.EMT_SOURCES[t.source] ?? t.source, when(t.createdAt), m.EMT_STATUSES[t.status] ?? t.status)}</p>
					{t.tactic && t.tactic !== "none" ? <p className="text-sm text-text-secondary">{m.EMT_TACTIC_LINE(m.EMT_TACTICS[t.tactic] ?? t.tactic, t.aiConfidence)}</p> : null}
					{d.reasons.length === 0 ? (
						<Note>{m.EMT_NO_REASONS}</Note>
					) : (
						<table className="w-full">
							<thead>
								<tr>
									<th className={TH}>{m.EMT_COL_SEVERITY}</th>
									<th className={TH}>{m.EMT_COL_REASON}</th>
									<th className={TH}>{m.EMT_COL_ACTION}</th>
								</tr>
							</thead>
							<tbody>
								{d.reasons.map((r, i) => (
									<tr key={`${r.code}-${i}`} className="border-t border-border-secondary">
										<td className={TD}>
											<Pill tone={SEVERITY_TONE[r.severity] ?? "neutral"}>{r.severity}</Pill>
										</td>
										<td className={TD}>
											{r.text}
											<div className="font-mono text-xs text-tertiary">{r.code}</div>
										</td>
										<td className={TD}>{m.EMT_ACTIONS[r.action] ?? r.action}</td>
									</tr>
								))}
							</tbody>
						</table>
					)}
				</Section>

				<Section title={m.EMT_LINKS} hint={m.EMT_LINKS_HINT}>
					{d.links.length === 0 ? (
						<Note>{m.EMT_NO_LINKS}</Note>
					) : (
						<div className="overflow-x-auto">
							<table className="w-full min-w-[640px]">
								<thead>
									<tr>
										<th className={TH}>{m.EMT_COL_HOST}</th>
										<th className={TH}>{m.EMT_COL_REPUTATION}</th>
										<th className={TH}>{m.EMT_COL_LOOKALIKE}</th>
										<th className={TH}>{m.EMT_COL_OTHER_EMAILS}</th>
										<th className={TH}>{m.EMT_COL_FINDINGS}</th>
									</tr>
								</thead>
								<tbody>
									{d.links.map((l) => (
										<tr key={l.host} className="border-t border-border-secondary">
											<td className={cx(TD, "font-mono")}>{l.host}</td>
											<td className={TD}>{l.reputation ? m.EMT_REPUTATION(l.reputation.source, l.reputation.confidence) : m.EMT_NO_REPUTATION}</td>
											<td className={TD}>{l.lookalikeOf ?? "—"}</td>
											<td className={TD}>
												{l.otherEmails > 0 ? (
													<button type="button" className={LINK} onClick={() => set({ id: undefined, host: l.host, days: "30" })}>
														{m.EMT_OTHER_EMAILS(l.otherEmails)}
													</button>
												) : (
													m.EMT_OTHER_EMAILS(0)
												)}
											</td>
											<td className={TD}>{l.findings.length ? l.findings.map((f) => f.text).join(" ") : "—"}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</Section>

				{d.hashes.length ? (
					<Section title={m.EMT_ATTACHMENTS}>
						<table className="w-full">
							<thead>
								<tr>
									<th className={TH}>{m.EMT_COL_SHA256}</th>
									<th className={TH}>{m.EMT_COL_REPUTATION}</th>
								</tr>
							</thead>
							<tbody>
								{d.hashes.map((h) => (
									<tr key={h.sha256} className="border-t border-border-secondary">
										<td className={cx(TD, "break-all font-mono text-xs")}>{h.sha256}</td>
										<td className={TD}>{h.reputation ? m.EMT_REPUTATION(h.reputation.source, h.reputation.confidence) : m.EMT_NO_REPUTATION}</td>
									</tr>
								))}
							</tbody>
						</table>
					</Section>
				) : null}

				<div className="grid gap-4 md:grid-cols-2">
					<Section title={m.EMT_CAMPAIGN}>
						{d.campaign && t.campaignKey ? (
							<div className="flex flex-col gap-1 text-sm text-text-secondary">
								<span>{m.EMT_CAMPAIGN_LINE(d.campaign.emails, d.campaign.recipients, when(d.campaign.firstAt), when(d.campaign.lastAt))}</span>
								<button type="button" className={LINK} onClick={() => set({ id: undefined, campaign: t.campaignKey!.slice(0, 12), days: "30" })}>
									{m.EMT_OPEN_CAMPAIGN_EMAILS}
								</button>
							</div>
						) : (
							<Note>{m.EMT_NO_CAMPAIGN}</Note>
						)}
					</Section>
					<Section title={m.EMT_CASE}>
						{d.case ? (
							<div className="flex flex-col gap-1 text-sm text-text-secondary">
								<span>{m.EMT_CASE_LINE(d.case.status, d.case.severity)}</span>
								<Link href={caseHref(d.case.id)} className={LINK}>
									{m.EMT_OPEN_CASE}
								</Link>
							</div>
						) : (
							<Note>{m.EMT_NO_CASE_WHY}</Note>
						)}
					</Section>
					<Section title={m.EMT_PEOPLE}>
						<div className="flex flex-wrap items-center gap-2 text-sm text-text-secondary">
							{t.sender ? (
								<button type="button" className={CHIP} onClick={() => set({ id: undefined, sender: t.sender! })}>
									{m.EMT_SENDER_CHIP(t.sender)}
								</button>
							) : null}
							{t.recipient ? (
								<button type="button" className={CHIP} onClick={() => set({ id: undefined, recipient: t.recipient! })}>
									{m.EMT_RECIPIENT_CHIP(t.recipient)}
								</button>
							) : null}
						</div>
						<p className="text-xs text-tertiary">{m.EMT_PEOPLE_HINT}</p>
					</Section>
					<Section title={m.EMT_DETAILS}>
						{d.details.state === "shown" ? (
							<dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
								<dt className="text-tertiary">{m.EMT_SUBJECT}</dt>
								<dd className="break-all text-text-primary">{d.details.subject}</dd>
								<dt className="text-tertiary">{m.EMT_SENDER}</dt>
								<dd className="break-all text-text-primary">{d.details.sender}</dd>
							</dl>
						) : d.details.state === "hidden" ? (
							<div className="flex flex-col gap-2">
								<Note>{d.canReveal ? m.EMT_DETAILS_HIDDEN : m.EMT_DETAILS_NOT_ALLOWED}</Note>
								{d.canReveal ? (
									<Button size="sm" color="secondary" onPress={() => setReveal(true)}>
										{m.EMT_REVEAL}
									</Button>
								) : null}
							</div>
						) : (
							<Note>{d.details.state === "unreadable" ? m.EMT_DETAILS_UNREADABLE : m.EMT_DETAILS_NOT_KEPT}</Note>
						)}
					</Section>
				</div>

				{d.body && d.body.state !== "not_kept" ? (
					<Section title={m.ECN_BODY}>
						{d.body.state === "shown" ? (
							<pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-bg-secondary p-3 text-xs text-text-secondary">{d.body.text}</pre>
						) : d.body.state === "hidden" ? (
							<div className="flex flex-col gap-2">
								<Note>{d.canReveal ? m.ECN_BODY_HIDDEN : m.ECN_BODY_NOT_ALLOWED}</Note>
								{d.canReveal ? (
									<Button size="sm" color="secondary" onPress={() => setReveal(true)}>
										{m.EMT_REVEAL}
									</Button>
								) : null}
							</div>
						) : (
							<Note>{m.ECN_BODY_UNREADABLE}</Note>
						)}
					</Section>
				) : t.source === "connector" ? (
					<Section title={m.ECN_BODY}>
						<Note>{m.ECN_BODY_NOT_KEPT}</Note>
					</Section>
				) : null}

				<Section title={m.EMT_RAW} hint={m.EMT_RAW_HINT}>
					<pre className="max-h-96 overflow-auto rounded-lg bg-bg-secondary p-3 font-mono text-xs text-text-secondary">{JSON.stringify(d.raw, null, 2)}</pre>
				</Section>
			</div>
		</Panel>
	);
}
