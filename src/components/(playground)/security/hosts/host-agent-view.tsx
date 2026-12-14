"use client";

/**
 * SHIELD: host agent — Security → Application security → Hosts. Every machine
 * a host agent runs on (servers, Kubernetes nodes, desktops), the ones with
 * open critical issues first; per host, its issues in plain sentences with
 * one-click actions (freeze, resume, kill, block the address, quarantine the
 * pod, resolve), the actions in force with undo, and what its sensor can and
 * cannot see. The organization's response settings sit beside it.
 * Presentation only: every route checks permission and scope again, and the
 * host runs every action through its own guards.
 */

import { useState } from "react";
import { toast } from "sonner";
import Link from "next/link";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import { fill, HOST_AUTO_ACTIONS, isPublicAddress, MAC_FILE_READS, sentenceParts, SUGGESTED_DECOY_PORTS, type HostAutoAction, type MacFileReads, type HostDetail, type HostIssue, type HostSettings, type HostSeverity, type HostSummary } from "@/lib/platform/host-agent/model";
import { sendJson, useJson } from "../automation/api";
// SHIELD: security drill-down — an issue shows its raw evidence and opens the client it was joined to.
import { actorInvestigationHref, maskCredentials, wafClientHref } from "@/lib/security/drill/record-links";
import { FIELD, LABEL, Loading, Note, Panel, Pill, Stat, when, type Tone } from "../automation/parts";

export const HOSTS_API = "/api/host-agent/hosts";
const SEVERITY_TONE: Record<HostSeverity, Tone> = { critical: "danger", high: "danger", medium: "warning", low: "info" };

type ListPayload = { hosts: HostSummary[]; mode: "monitor" | "auto"; threshold: number };

export function issueSentence(i: HostIssue): string {
	const m = getMessage();
	const { key, values } = sentenceParts(i);
	const template = (m as unknown as Record<string, string>)[key] ?? m.HA_SENTENCE_FALLBACK;
	return fill(template, values);
}

/** SHIELD: macos file reads — why a Mac's file reads are not watched ("" when they are). */
export function fileReadsNote(note: string): string {
	const m = getMessage();
	const words = note.split(/\s+/);
	if (words.includes("file_reads:paused_cpu_budget")) return m.HA_FILE_READS_PAUSED;
	if (words.includes("file_reads:off")) return m.HA_FILE_READS_OFF;
	return "";
}

export function coverageSentence(h: HostSummary): string {
	const m = getMessage();
	if (h.sensor === "ebpf") return m.HA_COVERAGE_EBPF;
	if (h.sensor === "proc") return m.HA_COVERAGE_PROC;
	if (h.sensor === "poll") return m.HA_COVERAGE_POLL;
	if (h.sensor === "eslogger") return m.HA_COVERAGE_ESLOGGER;
	if (h.sensor === "etw") return m.HA_COVERAGE_ETW;
	if (h.sensor === "none") return m.HA_COVERAGE_NONE;
	return m.HA_COVERAGE_UNKNOWN;
}

function HostList({ hosts, selected, onSelect }: { hosts: HostSummary[]; selected: string | null; onSelect: (id: string) => void }) {
	const m = getMessage();
	return (
		<ul className="flex flex-col divide-y divide-border-secondary">
			{hosts.map((h) => {
				const open = h.open.critical + h.open.high + h.open.medium + h.open.low;
				return (
					<li key={h.id}>
						<button type="button" onClick={() => onSelect(h.id)} className={`flex w-full flex-col gap-1 px-3 py-2 text-left hover:bg-bg-secondary ${selected === h.id ? "bg-bg-secondary" : ""}`} aria-pressed={selected === h.id}>
							<div className="flex flex-wrap items-center gap-2">
								<span className="text-sm font-medium text-text-primary">{h.hostname}</span>
								{h.cluster || h.node ? <span className="text-xs text-tertiary">{[h.cluster, h.node].filter(Boolean).join(" / ")}</span> : null}
								{!h.reporting ? <Pill tone="warning">{m.HA_NOT_REPORTING}</Pill> : null}
								{h.open.critical ? <Pill tone="danger">{m.HA_COUNT_CRITICAL(h.open.critical)}</Pill> : null}
								{h.open.high ? <Pill tone="danger">{m.HA_COUNT_HIGH(h.open.high)}</Pill> : null}
								{!open && h.reporting ? <Pill tone="good">{m.HA_NO_OPEN}</Pill> : null}
							</div>
							<span className="text-xs text-tertiary">{h.latest ? m.HA_LATEST(m.HA_KIND_LABELS[h.latest.kind] ?? h.latest.kind, when(h.latest.at)) : m.HA_NOTHING_YET}</span>
						</button>
					</li>
				);
			})}
		</ul>
	);
}

function IssueRow({ host, issue, onChange }: { host: HostDetail; issue: HostIssue; onChange: () => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const act = async (body: Record<string, unknown>, confirm?: string) => {
		if (confirm && !window.confirm(confirm)) return;
		setBusy(true);
		const res = await sendJson("POST", `${HOSTS_API}/${host.id}/actions`, { ...body, detectionId: issue.id });
		setBusy(false);
		if (!res.ok) toast.error(res.err);
		else toast.success(m.HA_ACTION_SENT);
		onChange();
	};
	const resolve = async (status: "open" | "resolved") => {
		setBusy(true);
		const res = await sendJson("POST", `/api/host-agent/detections/${issue.id}`, { status });
		setBusy(false);
		if (!res.ok) toast.error(res.err);
		onChange();
	};
	const p = issue.process;
	const address = issue.remote ?? issue.peer ?? (issue.client && isPublicAddress(issue.client) ? issue.client : null);
	return (
		<li className="flex flex-col gap-2 py-3">
			<div className="flex flex-wrap items-center gap-2">
				<Pill tone={SEVERITY_TONE[issue.severity]}>{m.HA_SEVERITY_LABELS[issue.severity]}</Pill>
				<span className="text-xs text-tertiary">{m.HA_KIND_LABELS[issue.kind] ?? issue.kind}</span>
				<span className="text-xs text-tertiary">{when(issue.at)}</span>
				<span className="text-xs text-tertiary">{m.HA_CONFIDENCE(Math.round(issue.confidence * 100))}</span>
				{issue.status === "resolved" ? <Pill tone="neutral">{m.HA_RESOLVED}</Pill> : null}
			</div>
			<p className="text-sm text-text-primary">{issueSentence(issue)}</p>
			{issue.score ? <p className="text-xs text-tertiary">{m.HA_SCORE_PARTS(Math.round(issue.score.score * 100), issue.score.distinct, issue.score.perMinute, issue.score.gapSeconds)}</p> : null}
			{issue.action && issue.action.kind !== "none" ? <p className="text-xs text-tertiary">{m.HA_HOST_DID(m.HA_ACTION_LABELS[issue.action.kind] ?? issue.action.kind, m.HA_ACTION_STATUS[issue.action.status] ?? issue.action.status, issue.action.reason ? m.HA_REASON_LABELS[issue.action.reason] ?? issue.action.reason : "")}</p> : null}
			{issue.blockId ? <p className="text-xs text-tertiary">{m.HA_BLOCKED_EVERYWHERE}</p> : null}
			{issue.alsoSeen.length ? <p className="text-xs text-tertiary">{m.HA_ALSO_SEEN(issue.alsoSeen.map((l) => m.HA_LAYER_LABELS[l] ?? l).join(", "))}</p> : null}
			{issue.peer ? <p className="text-xs text-tertiary">{m.HA_PEER(issue.peer)}</p> : null}
			{issue.client && issue.clientVia === "edge" ? <p className="text-xs text-tertiary">{m.HA_CLIENT_EDGE(issue.client, issue.edgeRequestId)}</p> : null}
			{issue.client ? (
				<div className="flex flex-wrap gap-3 text-xs">
					<Link href={actorInvestigationHref(issue.client.includes("/") ? "network" : "ip", issue.client)} className="font-medium text-brand-secondary hover:underline">
						{m.SECDRILL_OPEN_ACTOR}
					</Link>
					{issue.clientVia === "edge" ? (
						<Link href={wafClientHref(issue.client)} className="font-medium text-brand-secondary hover:underline">
							{m.SECDRILL_OPEN_CLIENT_EVENTS}
						</Link>
					) : null}
				</div>
			) : null}
			{issue.evidence.length || issue.file || issue.remote || p ? (
				<details className="text-xs">
					<summary className="cursor-pointer font-medium text-brand-secondary">{m.SECDRILL_RAW_EVIDENCE}</summary>
					<dl className="mt-1 grid grid-cols-[8rem_1fr] gap-x-3 gap-y-0.5 text-text-secondary">
						{p ? (
							<>
								<dt className="text-tertiary">{m.SECDRILL_FIELD_PROCESS}</dt>
								<dd className="break-all font-mono">{[p.name || "—", `pid ${p.pid}`, p.parent ? `← ${p.parent}` : "", p.container].filter(Boolean).join(" · ")}</dd>
							</>
						) : null}
						{issue.file ? (
							<>
								<dt className="text-tertiary">{m.SECDRILL_FIELD_FILE}</dt>
								<dd className="break-all font-mono">{issue.file}</dd>
							</>
						) : null}
						{issue.remote ? (
							<>
								<dt className="text-tertiary">{m.SECDRILL_FIELD_REMOTE}</dt>
								<dd className="break-all font-mono">{issue.remotePort ? `${issue.remote}:${issue.remotePort}` : issue.remote}</dd>
							</>
						) : null}
					</dl>
					{issue.evidence.length ? (
						<ul className="mt-1 flex flex-col gap-0.5 rounded bg-bg-secondary p-2 font-mono text-[11px] text-text-secondary">
							{issue.evidence.map((line, i) => (
								<li key={`${i}-${line.slice(0, 20)}`} className="break-all">
									{maskCredentials(line)}
								</li>
							))}
						</ul>
					) : null}
				</details>
			) : null}
			{issue.crumb && issue.crumb.kind !== "network" ? <p className="text-xs text-tertiary">{m.HA_CRUMB({ kind: issue.crumb.kind, state: issue.crumb.state, foreign: issue.crumb.foreign, host: issue.crumbHost })}</p> : null}
			<div className="flex flex-wrap gap-2">
				{p && p.pid > 2 ? (
					<>
						<Button size="sm" color="secondary" isDisabled={busy} onPress={() => act({ kind: "freeze", pid: p.pid, start: p.start, name: p.name })}>
							{m.HA_FREEZE}
						</Button>
						<Button size="sm" color="secondary" isDisabled={busy} onPress={() => act({ kind: "unfreeze", pid: p.pid, start: p.start, name: p.name })}>
							{m.HA_RESUME}
						</Button>
						<Button size="sm" color="primary-destructive" isDisabled={busy} onPress={() => act({ kind: "kill", pid: p.pid, start: p.start, name: p.name }, m.HA_KILL_CONFIRM(p.name || String(p.pid)))}>
							{m.HA_KILL}
						</Button>
					</>
				) : null}
				{address ? (
					<Button size="sm" color="secondary" isDisabled={busy} onPress={() => act({ kind: "block_ip", address })}>
						{m.HA_BLOCK_ADDRESS(address)}
					</Button>
				) : null}
				{p?.podUid && host.pods ? (
					<Button size="sm" color="secondary" isDisabled={busy} onPress={() => act({ kind: "quarantine_pod", podUid: p.podUid }, m.HA_QUARANTINE_CONFIRM)}>
						{m.HA_QUARANTINE}
					</Button>
				) : null}
				{issue.kind === "ai_agent_enumeration" ? (
					<Link href="/agent-authorization" className="self-center text-xs font-medium text-brand-secondary hover:underline">
						{m.HA_REVOKE_AGENT}
					</Link>
				) : null}
				<Button size="sm" color="tertiary" isDisabled={busy} onPress={() => resolve(issue.status === "open" ? "resolved" : "open")}>
					{issue.status === "open" ? m.HA_MARK_RESOLVED : m.HA_REOPEN}
				</Button>
			</div>
		</li>
	);
}

function Coverage({ host }: { host: HostDetail }) {
	const m = getMessage();
	const c = host.coverage;
	const items: [string, boolean][] = [
		[m.HA_SEES_EXEC, c.exec],
		[m.HA_SEES_CONNECT, c.connect],
		[m.HA_SEES_LISTEN, c.listen],
		[m.HA_SEES_FILES, c.files && c.fileProcess],
		[m.HA_SEES_PRIVILEGE, c.privilege],
		[m.HA_SEES_NAMESPACES, c.namespaces],
		[m.HA_SEES_MODULES, c.modules],
	];
	return (
		<div className="flex flex-col gap-2">
			<p className="text-sm text-text-secondary">{coverageSentence(host)}</p>
			{host.fallback ? <p className="text-xs text-tertiary">{m.HA_FALLBACK(host.fallback)}</p> : null}
			{fileReadsNote(c.note) ? <p className="text-xs text-text-secondary">{fileReadsNote(c.note)}</p> : null}
			<div className="flex flex-wrap gap-1.5">
				{items.map(([label, on]) => (
					<Pill key={label} tone={on ? "good" : "neutral"}>
						{on ? m.HA_SEES(label) : m.HA_DOES_NOT_SEE(label)}
					</Pill>
				))}
			</div>
			<p className="text-xs text-tertiary">{m.HA_FIREWALL_STATE[host.firewall] ?? host.firewall}</p>
			<p className="text-xs text-tertiary">{m.HA_LIMITS_NOTE}</p>
		</div>
	);
}

function InForce({ host, onChange }: { host: HostDetail; onChange: () => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const undo = async (id: string) => {
		setBusy(true);
		const res = await sendJson("POST", `${HOSTS_API}/${host.id}/actions/${encodeURIComponent(id)}/undo`);
		setBusy(false);
		if (!res.ok) toast.error(res.err);
		else toast.success(m.HA_ACTION_SENT);
		onChange();
	};
	if (!host.actionsInForce.length && !host.requested.length) return <Note>{m.HA_NO_ACTIONS}</Note>;
	return (
		<div className="flex flex-col gap-3">
			{host.actionsInForce.length ? (
				<ul className="flex flex-col divide-y divide-border-secondary">
					{host.actionsInForce.map((a) => (
						<li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
							<span className="text-text-secondary">{m.HA_IN_FORCE(m.HA_ACTION_LABELS[a.kind] ?? a.kind, a.target, a.source === "auto" ? m.HA_SOURCE_AUTO : a.source === "server" ? m.HA_SOURCE_SERVER : m.HA_SOURCE_PERSON, when(a.expires))}</span>
							{a.source !== "server" ? (
								<Button size="sm" color="secondary" isDisabled={busy} onPress={() => undo(a.id)}>
									{m.HA_UNDO}
								</Button>
							) : null}
						</li>
					))}
				</ul>
			) : null}
			{host.requested.length ? (
				<div className="flex flex-col gap-1">
					<span className={LABEL}>{m.HA_REQUESTED}</span>
					<ul className="flex flex-col gap-1 text-xs text-tertiary">
						{host.requested.slice(0, 10).map((r) => (
							<li key={r.id}>{m.HA_REQUESTED_ROW(m.HA_ACTION_LABELS[r.kind] ?? r.kind, m.HA_ACTION_STATUS[r.status] ?? r.status, r.reason ? m.HA_REASON_LABELS[r.reason] ?? r.reason : "", when(r.createdAt))}</li>
						))}
					</ul>
				</div>
			) : null}
		</div>
	);
}

function HostPanel({ id }: { id: string }) {
	const m = getMessage();
	const { data, loading, error, reload } = useJson<{ host: HostDetail }>(`${HOSTS_API}/${id}`);
	const [issueFilter, setIssueFilter] = useState<"critical" | "high" | "open" | null>(null);
	if (loading && !data) return <Loading label={m.HA_LOADING} />;
	if (error) return <Note tone="error">{error}</Note>;
	if (!data) return null;
	const h = data.host;
	const open = h.issues.filter((i) => i.status === "open");
	// SHIELD: drill-down — the tiles narrow the issues (#35): open critical, open high, or every open one.
	const shown = issueFilter ? open.filter((i) => issueFilter === "open" || i.severity === issueFilter) : h.issues;
	const toggle = (f: "critical" | "high" | "open") => setIssueFilter((cur) => (cur === f ? null : f));
	return (
		<div className="flex flex-col gap-4">
			<div className="grid grid-cols-2 gap-2 md:grid-cols-4">
				<Stat label={m.HA_STAT_CRITICAL} value={h.open.critical} tone={h.open.critical ? "danger" : "neutral"} onClick={() => toggle("critical")} active={issueFilter === "critical"} />
				<Stat label={m.HA_STAT_HIGH} value={h.open.high} tone={h.open.high ? "danger" : "neutral"} onClick={() => toggle("high")} active={issueFilter === "high"} />
				<Stat label={m.HA_STAT_OPEN} value={open.length} onClick={() => toggle("open")} active={issueFilter === "open"} />
				<Stat label={m.HA_STAT_LAST} value={h.lastHeartbeatAt ? when(h.lastHeartbeatAt) : m.HA_NEVER} tone={h.reporting ? "good" : "warning"} onClick={() => document.getElementById("ha-coverage")?.scrollIntoView({ behavior: "smooth", block: "start" })} />
			</div>
			<Panel title={m.HA_ISSUES}>
				{shown.length ? (
					<ul className="flex flex-col divide-y divide-border-secondary">
						{shown.map((i) => (
							<IssueRow key={i.id} host={h} issue={i} onChange={reload} />
						))}
					</ul>
				) : (
					<Note>{m.HA_NO_ISSUES}</Note>
				)}
			</Panel>
			<Panel title={m.HA_ACTIONS_TITLE}>
				<InForce host={h} onChange={reload} />
			</Panel>
			<div id="ha-coverage">
				<Panel title={m.HA_COVERAGE_TITLE}>
					<Coverage host={h} />
				</Panel>
			</div>
			<Panel title={m.HA_SURFACE_TITLE}>
				<p className="text-sm text-text-secondary">{h.listening.length ? m.HA_LISTENING(h.listening.map((l) => `${l.port} (${l.process || "?"})`).join(", ")) : m.HA_LISTENING_NONE}</p>
				<p className="mt-1 text-xs text-tertiary">{m.HA_DECOYS(h.decoys.files, h.decoys.ports.join(", ") || m.HA_NONE)}</p>
				{h.decoys.skipped.length ? <p className="mt-1 text-xs text-tertiary">{m.HA_DECOYS_SKIPPED(h.decoys.skipped.map((s) => s.port).join(", "))}</p> : null}
				{h.decoys.uploadFolders || h.decoys.uploadsIssue ? <p className="mt-1 text-xs text-tertiary">{m.HA_DECOY_UPLOADS_STATE(h.decoys.uploadFolders, h.decoys.uploadsIssue)}</p> : null}
			</Panel>
		</div>
	);
}

function SettingsPanel() {
	const m = getMessage();
	const { data, loading, error, denied, reload } = useJson<HostSettings>("/api/host-agent/settings");
	const [draft, setDraft] = useState<HostSettings | null>(null);
	const [busy, setBusy] = useState(false);
	if (loading && !data) return <Loading label={m.HA_LOADING} />;
	if (denied) return <Note>{m.HA_SETTINGS_DENIED}</Note>;
	if (error) return <Note tone="error">{error}</Note>;
	if (!data) return null;
	const s = draft ?? data;
	const set = (patch: Partial<HostSettings>) => setDraft({ ...s, ...patch });
	const lines = (v: string) => v.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
	const save = async () => {
		setBusy(true);
		const res = await sendJson("PUT", "/api/host-agent/settings", s);
		setBusy(false);
		if (!res.ok) {
			toast.error(res.err);
			return;
		}
		toast.success(m.HA_SETTINGS_SAVED);
		setDraft(null);
		reload();
	};
	return (
		<div className="flex flex-col gap-3">
			<p className="text-sm text-text-secondary">{s.mode === "auto" ? m.HA_MODE_AUTO_SENTENCE(Math.round(s.threshold * 100)) : m.HA_MODE_MONITOR_SENTENCE}</p>
			<label className={LABEL}>
				{m.HA_SETTING_MODE}
				<select className={FIELD} value={s.mode} onChange={(e) => set({ mode: e.target.value === "auto" ? "auto" : "monitor" })}>
					<option value="monitor">{m.HA_MODE_MONITOR}</option>
					<option value="auto">{m.HA_MODE_AUTO}</option>
				</select>
			</label>
			<label className={LABEL}>
				{m.HA_SETTING_THRESHOLD}
				<input className={FIELD} type="number" min={50} max={99} value={Math.round(s.threshold * 100)} onChange={(e) => set({ threshold: Math.min(0.99, Math.max(0.5, Number(e.target.value) / 100)) })} />
			</label>
			<fieldset className="flex flex-col gap-1">
				<legend className={LABEL}>{m.HA_SETTING_ACTIONS}</legend>
				{HOST_AUTO_ACTIONS.map((a) => (
					<label key={a} className="flex items-center gap-2 text-sm text-text-secondary">
						<input type="checkbox" checked={s.actions.includes(a)} onChange={(e) => set({ actions: e.target.checked ? [...s.actions, a] : s.actions.filter((x: HostAutoAction) => x !== a) })} />
						{m.HA_ACTION_LABELS[a]}
					</label>
				))}
			</fieldset>
			<label className="flex items-center gap-2 text-sm text-text-secondary">
				<input type="checkbox" checked={s.fanOut} onChange={(e) => set({ fanOut: e.target.checked })} />
				{m.HA_SETTING_FAN_OUT}
			</label>
			<label className={LABEL}>
				{m.HA_SETTING_TTL}
				<input className={FIELD} type="number" min={1} max={1440} value={s.ttlMinutes} onChange={(e) => set({ ttlMinutes: Math.max(1, Math.min(1440, Math.round(Number(e.target.value) || 60))) })} />
			</label>
			<label className={LABEL}>
				{m.HA_SETTING_ALLOW_PROCESSES}
				<input className={FIELD} value={s.allowProcesses.join(", ")} onChange={(e) => set({ allowProcesses: lines(e.target.value) })} placeholder="myapp, /opt/tools/scanner" />
			</label>
			<label className={LABEL}>
				{m.HA_SETTING_ALLOW_ADDRESSES}
				<input className={FIELD} value={s.allowAddresses.join(", ")} onChange={(e) => set({ allowAddresses: lines(e.target.value) })} placeholder="203.0.113.0/24" />
			</label>
			<label className={LABEL}>
				{m.HA_SETTING_MANAGEMENT}
				<input className={FIELD} value={s.managementAddresses.join(", ")} onChange={(e) => set({ managementAddresses: lines(e.target.value) })} placeholder="198.51.100.10" />
			</label>
			<label className="flex items-center gap-2 text-sm text-text-secondary">
				<input type="checkbox" checked={s.honeypots} onChange={(e) => set({ honeypots: e.target.checked, decoyPorts: e.target.checked && !s.decoyPorts.length ? [...SUGGESTED_DECOY_PORTS] : s.decoyPorts })} />
				{m.HA_SETTING_HONEYPOTS}
			</label>
			{s.honeypots ? (
				<label className={LABEL}>
					{m.HA_SETTING_DECOY_PORTS}
					<input className={FIELD} value={s.decoyPorts.join(", ")} onChange={(e) => set({ decoyPorts: lines(e.target.value).map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 65536).slice(0, 16) })} />
				</label>
			) : null}
			{s.honeypots ? (
				<label className="flex items-center gap-2 text-sm text-text-secondary" title={m.HA_SETTING_DECOY_UPLOADS_HINT}>
					<input type="checkbox" checked={s.decoyUploads} onChange={(e) => set({ decoyUploads: e.target.checked })} />
					{m.HA_SETTING_DECOY_UPLOADS}
				</label>
			) : null}
			<label className="flex items-center gap-2 text-sm text-text-secondary" title={m.HA_SETTING_PERSISTENCE_HINT}>
				<input type="checkbox" checked={s.persistenceWatch} onChange={(e) => set({ persistenceWatch: e.target.checked })} />
				{m.HA_SETTING_PERSISTENCE}
			</label>
			<label className="flex items-center gap-2 text-sm text-text-secondary" title={m.HA_SETTING_STRICT_CRED_READS_HINT}>
				<input type="checkbox" checked={s.strictCredentialReads} onChange={(e) => set({ strictCredentialReads: e.target.checked })} />
				{m.HA_SETTING_STRICT_CRED_READS}
			</label>
			<label className={LABEL} title={m.HA_SETTING_MAC_FILE_READS_HINT}>
				{m.HA_SETTING_MAC_FILE_READS}
				<select className={FIELD} value={s.macFileReads} onChange={(e) => set({ macFileReads: e.target.value as MacFileReads })}>
					{MAC_FILE_READS.map((v) => (
						<option key={v} value={v}>
							{m.HA_MAC_FILE_READS_OPTIONS[v]}
						</option>
					))}
				</select>
			</label>
			<label className="flex items-center gap-2 text-sm text-text-secondary">
				<input type="checkbox" checked={s.captureArgs} onChange={(e) => set({ captureArgs: e.target.checked })} />
				{m.HA_SETTING_CAPTURE_ARGS}
			</label>
			<p className="text-xs text-tertiary">{m.HA_GUARDS_NOTE}</p>
			<div className="flex gap-2">
				<Button size="sm" color="primary" isDisabled={busy || !draft} onPress={save}>
					{m.HA_SAVE}
				</Button>
				{draft ? (
					<Button size="sm" color="secondary" isDisabled={busy} onPress={() => setDraft(null)}>
						{m.HA_CANCEL}
					</Button>
				) : null}
			</div>
		</div>
	);
}

export default function HostAgentView() {
	const m = getMessage();
	const { data, loading, error, denied } = useJson<ListPayload>(HOSTS_API);
	const [selected, setSelected] = useState<string | null>(null);
	if (loading && !data) return <Loading label={m.HA_LOADING} />;
	if (denied) return <Note>{error ?? m.HA_DENIED}</Note>;
	if (error) return <Note tone="error">{error}</Note>;
	const hosts = data?.hosts ?? [];
	const current = selected ?? hosts[0]?.id ?? null;
	return (
		<div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(16rem,22rem)_1fr]">
			<div className="flex flex-col gap-4">
				<Panel title={m.HA_HOSTS_TITLE}>
					{hosts.length ? (
						<HostList hosts={hosts} selected={current} onSelect={setSelected} />
					) : (
						<div className="flex flex-col gap-2">
							<Note>{m.HA_EMPTY}</Note>
							<code className="rounded bg-bg-secondary p-2 text-xs break-all text-text-secondary">{m.HA_INSTALL_LINE}</code>
						</div>
					)}
				</Panel>
				<Panel title={m.HA_SETTINGS_TITLE}>
					<SettingsPanel />
				</Panel>
			</div>
			<div className="min-w-0">{current ? <HostPanel key={current} id={current} /> : <Note>{m.HA_PICK_HOST}</Note>}</div>
		</div>
	);
}
