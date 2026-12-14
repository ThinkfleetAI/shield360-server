"use client";

// SHIELD: operator console — one customer: relay and telemetry health, the
// work-done funnel, scores, what is open (each number opens the queue
// filtered to it), sending back a finding, a proposed action, a playbook
// trigger or a reply, what was sent and what became of it, and the monthly
// report. Everything here is what the customer's relay sent; detail stays in
// the customer's install.

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import { formatDateTime } from "@/utils/date";
import { ConnectionOnce } from "@/components/ops/ops-customers";
import { OpsHeader, OpsLoadState, SeverityPill, opsFetch, type Loaded } from "@/components/ops/ops-shared";

type Row = Record<string, unknown>;
type Overview = {
	id: string;
	name: string;
	status: string;
	tier: string | null;
	selfHosted: boolean;
	enrolled: boolean;
	keyFingerprint: string | null;
	enrolExpiresAt: string | null;
	lastBatchAt: string | null;
	relay: "healthy" | "attention" | "disconnected" | "waiting";
	funnel: Row | null;
	health: Row[];
	cves: Row[];
	environments: Row[];
	findings: Row[];
	playbooks: Row[];
	actions: Row[];
	scores: { cves: Row | null; sensors: Row | null; findingsMetTarget: { met: number; of: number } | null };
	months: string[];
	outbound: { id: string; type: string; createdByName: string; createdAt: string; deliveredAt: string | null; ackedAt: string | null; outcome: string | null; reason: string | null; resultRef: string | null; expired: boolean }[];
};

type SendType = "finding" | "action" | "playbook_trigger" | "reply";
const SEND_TYPES: SendType[] = ["finding", "action", "playbook_trigger", "reply"];
const SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
const CATEGORIES = ["spend", "shadow_ai", "data", "agents", "coverage", "compliance", "vulnerability", "other"] as const;
const ACTION_KINDS = ["block_address", "virtual_patch", "route_waf_block", "revoke_device"] as const;
const TEMPLATE_KIND: Record<string, (typeof ACTION_KINDS)[number]> = { block_address: "block_address", virtual_patch_kev: "virtual_patch", route_waf_block: "route_waf_block" };

const num = (v: unknown) => (typeof v === "number" ? v : 0);
const text = (v: unknown) => (typeof v === "string" ? v : "");

function Tile({ title, children, href }: { title: string; children: React.ReactNode; href?: string }) {
	const body = (
		<>
			<p className="text-[11px] font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{title}</p>
			<div className="mt-1 text-xs">{children}</div>
		</>
	);
	const tone = "rounded-md border border-stone-200 bg-white p-3 dark:border-stone-800 dark:bg-stone-900";
	return href ? (
		<Link href={href} className={`${tone} block hover:border-stone-400 dark:hover:border-stone-600`}>
			{body}
		</Link>
	) : (
		<div className={tone}>{body}</div>
	);
}

function paramsFor(kind: string, fields: Record<string, string>): Row {
	if (kind === "block_address") return { address: fields.address?.trim() };
	if (kind === "virtual_patch") return { advisory: fields.advisory?.trim(), asset: fields.asset?.trim(), layer: fields.layer || "edge" };
	if (kind === "route_waf_block") return { route: fields.route?.trim() };
	return { kid: fields.kid?.trim() };
}

function ParamFields({ kind, fields, set }: { kind: string; fields: Record<string, string>; set: (k: string, v: string) => void }) {
	const m = getMessage();
	const input = (key: string, label: string) => (
		<div className="flex flex-col gap-1" key={key}>
			<Label htmlFor={`ops-param-${key}`} className="text-xs">{label}</Label>
			<Input id={`ops-param-${key}`} value={fields[key] ?? ""} onChange={(e) => set(key, e.target.value)} className="h-8 w-56 text-xs" />
		</div>
	);
	if (kind === "block_address") return input("address", m.MANAGED_ACTION_FIELD_ADDRESS);
	if (kind === "virtual_patch")
		return (
			<>
				{input("advisory", m.MANAGED_ACTION_FIELD_ADVISORY)}
				{input("asset", m.MANAGED_ACTION_FIELD_APP)}
				<div className="flex flex-col gap-1">
					<Label htmlFor="ops-param-layer" className="text-xs">{m.MANAGED_ACTION_FIELD_LAYER}</Label>
					<select id="ops-param-layer" value={fields.layer ?? "edge"} onChange={(e) => set("layer", e.target.value)} className="h-8 rounded-md border border-stone-300 bg-white px-2 text-xs dark:border-stone-700 dark:bg-stone-950">
						<option value="edge">{m.MANAGED_ACTION_LAYER_LABEL.edge}</option>
						<option value="sdk">{m.MANAGED_ACTION_LAYER_LABEL.sdk}</option>
					</select>
				</div>
			</>
		);
	if (kind === "route_waf_block") return input("route", m.MANAGED_ACTION_FIELD_ROUTE);
	return input("kid", m.MANAGED_ACTION_FIELD_DEVICE);
}

function SendBack({ overview, onSent }: { overview: Overview; onSent: () => Promise<void> }) {
	const m = getMessage();
	const [type, setType] = useState<SendType>("finding");
	const [fields, setFields] = useState<Record<string, string>>({ severity: "high", category: "other", kind: "block_address", layer: "edge" });
	const [busy, setBusy] = useState(false);
	const set = (k: string, v: string) => setFields((f) => ({ ...f, [k]: v }));
	const openFindings = overview.findings.filter((f) => f.status === "open" || f.status === "acknowledged");
	const activePlaybooks = overview.playbooks.filter((p) => p.active !== false);
	const tier = overview.tier;
	const allowed = (t: SendType) => (t === "action" ? tier === "guard" || tier === "guard_plus" : t === "playbook_trigger" ? tier === "guard_plus" : true);
	const hours = fields.duration ? Math.round(Number(fields.duration) * 60) : undefined;

	const body = (): Row => {
		if (type === "finding") return { severity: fields.severity, category: fields.category, title: fields.title, summary: fields.summary, recommendation: fields.recommendation || undefined, databaseConfigId: fields.environment || undefined };
		if (type === "action") return { findingId: fields.findingId, kind: fields.kind, params: paramsFor(fields.kind, fields), reason: fields.reason, impact: fields.impact || undefined, durationMinutes: hours };
		if (type === "playbook_trigger") {
			const playbook = activePlaybooks.find((p) => p.id === fields.playbookId);
			return { playbookId: fields.playbookId, params: paramsFor(TEMPLATE_KIND[text(playbook?.template)] ?? "block_address", fields), reason: fields.reason, findingId: fields.findingId || undefined, durationMinutes: hours };
		}
		return { findingId: fields.findingId, note: fields.note };
	};

	const send = async () => {
		setBusy(true);
		const result = await opsFetch(`/api/ops/customers/${overview.id}/outbound`, { method: "POST", body: JSON.stringify({ type, body: body() }) });
		setBusy(false);
		if (!result.ok) {
			toast.error(result.message, { id: "ops-send" });
			return;
		}
		toast.success(m.OPS_SENT, { id: "ops-send" });
		setFields((f) => ({ severity: f.severity, category: f.category, kind: f.kind, layer: f.layer }));
		await onSent();
	};

	const select = (key: string, label: string, options: { value: string; label: string }[], allowEmpty = false) => (
		<div className="flex flex-col gap-1">
			<Label htmlFor={`ops-send-${key}`} className="text-xs">{label}</Label>
			<select id={`ops-send-${key}`} value={fields[key] ?? ""} onChange={(e) => set(key, e.target.value)} className="h-8 max-w-xs rounded-md border border-stone-300 bg-white px-2 text-xs dark:border-stone-700 dark:bg-stone-950">
				{allowEmpty ? <option value="">{m.OPS_NONE_SELECTED}</option> : null}
				{options.map((o) => (
					<option key={o.value} value={o.value}>{o.label}</option>
				))}
			</select>
		</div>
	);
	const findingOptions = openFindings.map((f) => ({ value: text(f.id), label: m.OPS_FINDING_OPTION(m.MANAGED_FINDING_SEVERITY_LABEL[f.severity as "high"] ?? text(f.severity), m.MANAGED_FINDING_CATEGORY_LABEL[f.category as "other"] ?? text(f.category), text(f.id)) }));
	const area = (key: string, label: string) => (
		<div className="flex max-w-xl flex-col gap-1">
			<Label htmlFor={`ops-send-${key}`} className="text-xs">{label}</Label>
			<Textarea id={`ops-send-${key}`} value={fields[key] ?? ""} onChange={(e) => set(key, e.target.value)} className="min-h-16 text-xs" />
		</div>
	);
	const line = (key: string, label: string) => (
		<div className="flex flex-col gap-1">
			<Label htmlFor={`ops-send-${key}`} className="text-xs">{label}</Label>
			<Input id={`ops-send-${key}`} value={fields[key] ?? ""} onChange={(e) => set(key, e.target.value)} className="h-8 w-72 text-xs" />
		</div>
	);

	const disabled = overview.status !== "active" || !overview.enrolled;
	return (
		<section className="flex flex-col gap-2" data-testid="ops-send-back">
			<h2 className="text-sm font-semibold">{m.OPS_SEND_TITLE}</h2>
			<p className="max-w-2xl text-xs text-stone-500 dark:text-stone-400">{m.OPS_SEND_HINT}</p>
			{disabled ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.OPS_SEND_DISABLED}</p> : null}
			<div className="flex flex-wrap gap-1">
				{SEND_TYPES.map((t) => (
					<Button key={t} size="sm" variant={t === type ? "default" : "outline"} className="h-7 text-xs" disabled={!allowed(t)} title={!allowed(t) ? m.OPS_SEND_TIER(t) : undefined} onClick={() => setType(t)}>
						{m.OPS_SEND_TYPE[t]}
					</Button>
				))}
			</div>
			<div className="flex flex-wrap items-end gap-2">
				{type === "finding" ? (
					<>
						{select("severity", m.MANAGED_FINDING_SEVERITY, SEVERITIES.map((s) => ({ value: s, label: m.MANAGED_FINDING_SEVERITY_LABEL[s] })))}
						{select("category", m.MANAGED_FINDING_CATEGORY, CATEGORIES.map((c) => ({ value: c, label: m.MANAGED_FINDING_CATEGORY_LABEL[c] })))}
						{select("environment", m.MANAGED_PLAYBOOK_FIELD_ENVIRONMENT, overview.environments.map((e) => ({ value: text(e.id), label: text(e.name) || text(e.kind) || text(e.id) })), true)}
						{line("title", m.MANAGED_FINDING_TITLE_LABEL)}
					</>
				) : null}
				{type === "action" ? (
					<>
						{select("findingId", m.OPS_FIELD_FINDING, findingOptions, true)}
						{select("kind", m.MANAGED_ACTION_FIELD_KIND, ACTION_KINDS.map((k) => ({ value: k, label: m.MANAGED_ACTION_KIND_LABEL[k] })))}
						<ParamFields kind={fields.kind} fields={fields} set={set} />
						{line("duration", m.MANAGED_ACTION_FIELD_DURATION)}
					</>
				) : null}
				{type === "playbook_trigger" ? (
					<>
						{select("playbookId", m.MANAGED_PLAYBOOK_FIELD_TEMPLATE, activePlaybooks.map((p) => ({ value: text(p.id), label: text(p.name) || m.MANAGED_PLAYBOOK_TEMPLATE_NAME[p.template as "block_address"] || text(p.id) })), true)}
						{fields.playbookId ? <ParamFields kind={TEMPLATE_KIND[text(activePlaybooks.find((p) => p.id === fields.playbookId)?.template)] ?? "block_address"} fields={fields} set={set} /> : null}
						{select("findingId", m.OPS_FIELD_FINDING, findingOptions, true)}
						{line("duration", m.MANAGED_ACTION_FIELD_DURATION)}
					</>
				) : null}
				{type === "reply" ? select("findingId", m.OPS_FIELD_FINDING, findingOptions, true) : null}
			</div>
			{type === "finding" ? (
				<>
					{area("summary", m.MANAGED_FINDING_SUMMARY_LABEL)}
					{area("recommendation", m.MANAGED_FINDING_RECOMMENDATION_LABEL)}
				</>
			) : null}
			{type === "action" || type === "playbook_trigger" ? area("reason", m.MANAGED_ACTION_FIELD_REASON) : null}
			{type === "action" ? area("impact", m.MANAGED_ACTION_FIELD_IMPACT) : null}
			{type === "reply" ? area("note", m.OPS_FIELD_NOTE) : null}
			<div>
				<Button size="sm" className="h-8" disabled={busy || disabled || !allowed(type)} onClick={() => void send()}>
					{busy ? m.OPS_SENDING : m.OPS_SEND}
				</Button>
			</div>
		</section>
	);
}

export default function OpsCustomer({ id }: { id: string }) {
	const m = getMessage();
	const [loaded, setLoaded] = useState<Loaded<Overview>>({ state: "loading" });
	const [admin, setAdmin] = useState(false);
	const [connection, setConnection] = useState<string | null>(null);
	const [month, setMonth] = useState("");

	const load = useCallback(async () => {
		const [result, me] = await Promise.all([opsFetch<Overview>(`/api/ops/customers/${id}`), opsFetch<{ viewer: { admin: boolean } }>("/api/ops/customers")]);
		if (me.ok) setAdmin(me.data.viewer.admin);
		setLoaded(result.ok ? { state: "ready", data: result.data } : { state: "failed", message: result.message, mfa: result.mfa });
		if (result.ok) setMonth((current) => current || result.data.months[0] || "");
	}, [id]);

	useEffect(() => {
		void load();
	}, [load]);

	const patch = async (body: Row, done: string) => {
		const result = await opsFetch<{ connection?: string }>(`/api/ops/customers/${id}`, { method: "PATCH", body: JSON.stringify(body) });
		if (!result.ok) {
			toast.error(result.message, { id: "ops-customer" });
			return;
		}
		if (result.data.connection) setConnection(result.data.connection);
		toast.success(done, { id: "ops-customer" });
		await load();
	};

	if (loaded.state !== "ready") {
		return (
			<div className="flex flex-col">
				<OpsHeader current="customer" />
				<OpsLoadState loaded={loaded} onRetry={() => void load()} />
			</div>
		);
	}
	const o = loaded.data;
	const queue = `/ops?customerId=${o.id}`;
	const sensors = o.scores.sensors;
	const cves = o.scores.cves;
	const prevented = (o.funnel?.prevented ?? {}) as Row;

	return (
		<div className="flex flex-col" data-testid="ops-customer">
			<OpsHeader current="customer" />
			<div className="flex flex-col gap-5 p-4">
				<section className="flex flex-wrap items-start justify-between gap-3">
					<div>
						<h1 className="text-lg font-semibold">{o.name}</h1>
						<p className="text-xs text-stone-500 dark:text-stone-400">
							{m.OPS_CUSTOMER_SUBTITLE(o.tier ? m.MANAGED_TIER_LABEL[o.tier as "watch"] ?? o.tier : null, o.selfHosted, m.OPS_RELAY_STATE[o.relay], o.lastBatchAt ? formatDateTime(o.lastBatchAt) : null)}
						</p>
						<p className="text-xs text-stone-500 dark:text-stone-400">{o.enrolled ? m.OPS_ENROLLED(o.keyFingerprint ?? "") : m.OPS_NOT_ENROLLED(o.enrolExpiresAt ? formatDateTime(o.enrolExpiresAt) : null)}</p>
						{o.status !== "active" ? <p className="text-xs text-red-700 dark:text-red-300">{m.OPS_DISABLED_NOTE}</p> : null}
					</div>
					{admin ? (
						<div className="flex flex-wrap gap-2">
							<Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => void patch({ reissue: true }, m.OPS_REISSUED)}>{m.OPS_REISSUE}</Button>
							<Button size="sm" variant={o.status === "active" ? "destructive" : "outline"} className="h-8 text-xs" onClick={() => void patch({ status: o.status === "active" ? "disabled" : "active" }, o.status === "active" ? m.OPS_DISABLED_DONE : m.OPS_ENABLED_DONE)}>
								{o.status === "active" ? m.OPS_DISABLE : m.OPS_ENABLE}
							</Button>
						</div>
					) : null}
				</section>
				{connection ? <ConnectionOnce connection={connection} onDone={() => setConnection(null)} /> : null}

				<section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
					<Tile title={m.OPS_TILE_OPEN} href={queue}>
						<p className="text-2xl font-semibold tabular-nums">{o.findings.filter((f) => f.status === "open").length}</p>
						<p className="text-stone-500 dark:text-stone-400">{m.OPS_TILE_OPEN_HINT}</p>
					</Tile>
					<Tile title={m.OPS_TILE_FUNNEL} href={queue}>
						{o.funnel ? (
							<ol className="flex flex-col gap-0.5">
								<li>{m.OPS_FUNNEL_ROW(m.OPS_FUNNEL.alertsRaised, num(o.funnel.alertsRaised))}</li>
								<li>{m.OPS_FUNNEL_ROW(m.OPS_FUNNEL.casesOpened, num(o.funnel.casesOpened))}</li>
								<li>{m.OPS_FUNNEL_ROW(m.OPS_FUNNEL.casesEscalated, num(o.funnel.casesEscalated))}</li>
								<li>{m.OPS_FUNNEL_ROW(m.OPS_FUNNEL.findingsOpened, num(o.funnel.findingsOpened))}</li>
								<li className="text-stone-500 dark:text-stone-400">{m.OPS_FUNNEL_PREVENTED(num(prevented.edgeBlocked) + num(prevented.edgeChallenged), num(prevented.virtualPatchesBlocking))}</li>
							</ol>
						) : (
							<p className="text-stone-500 dark:text-stone-400">{m.OPS_NOT_REPORTED}</p>
						)}
					</Tile>
					<Tile title={m.OPS_TILE_HEALTH}>
						{sensors ? (
							<p>{m.OPS_HEALTH_COUNTS(num(sensors.healthy), num(sensors.attention), num(sensors.disconnected))}</p>
						) : (
							<p className="text-stone-500 dark:text-stone-400">{m.OPS_NOT_REPORTED}</p>
						)}
					</Tile>
					<Tile title={m.OPS_TILE_CVES}>
						{cves ? (
							<p>{m.OPS_CVE_COUNTS(num(cves.open), num(cves.kev), num(cves.unprotected), num(cves.block))}</p>
						) : (
							<p className="text-stone-500 dark:text-stone-400">{m.OPS_NOT_REPORTED}</p>
						)}
						{o.scores.findingsMetTarget ? <p className="mt-1 text-stone-500 dark:text-stone-400">{m.OPS_MET_TARGET(o.scores.findingsMetTarget.met, o.scores.findingsMetTarget.of)}</p> : null}
					</Tile>
				</section>

				<section className="flex flex-col gap-2">
					<h2 className="text-sm font-semibold">{m.OPS_FINDINGS_TITLE}</h2>
					{o.findings.length ? (
						<ul className="flex flex-col gap-1 text-xs">
							{o.findings.slice(0, 50).map((f) => (
								<li key={text(f.id)} className="flex flex-wrap items-center gap-2">
									<SeverityPill severity={text(f.severity)} />
									<span>{m.MANAGED_FINDING_CATEGORY_LABEL[f.category as "other"] ?? text(f.category)}</span>
									<span className="text-stone-500 dark:text-stone-400">{m.MANAGED_FINDING_STATUS_LABEL[f.status as "open"] ?? text(f.status)}</span>
									<span className="font-mono text-[10px] text-stone-400">{text(f.id)}</span>
								</li>
							))}
						</ul>
					) : (
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.OPS_FINDINGS_NONE}</p>
					)}
				</section>

				<SendBack overview={o} onSent={load} />

				<section className="flex flex-col gap-2">
					<h2 className="text-sm font-semibold">{m.OPS_SENT_TITLE}</h2>
					{o.outbound.length ? (
						<ul className="flex flex-col gap-1 text-xs">
							{o.outbound.map((s) => (
								<li key={s.id}>{m.OPS_SENT_ROW(m.OPS_SEND_TYPE[s.type as SendType] ?? s.type, s.createdByName, formatDateTime(s.createdAt), s.expired ? "expired" : s.outcome ?? (s.deliveredAt ? "delivered" : "waiting"), s.reason)}</li>
							))}
						</ul>
					) : (
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.OPS_SENT_NONE}</p>
					)}
				</section>

				<section className="flex flex-col gap-2">
					<h2 className="text-sm font-semibold">{m.OPS_REPORT_TITLE}</h2>
					{o.months.length ? (
						<div className="flex flex-wrap items-end gap-2">
							<select aria-label={m.OPS_REPORT_MONTH} value={month} onChange={(e) => setMonth(e.target.value)} className="h-8 rounded-md border border-stone-300 bg-white px-2 text-xs dark:border-stone-700 dark:bg-stone-950">
								{o.months.map((mm) => (
									<option key={mm} value={mm}>{mm}</option>
								))}
							</select>
							<a href={`/api/ops/customers/${o.id}/report?month=${encodeURIComponent(month)}`} className="inline-flex h-8 items-center rounded-md border border-stone-300 px-3 text-xs font-medium hover:bg-stone-100 dark:border-stone-700 dark:hover:bg-stone-800">
								{m.OPS_REPORT_DOWNLOAD}
							</a>
						</div>
					) : (
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.OPS_REPORT_NONE}</p>
					)}
				</section>
			</div>
		</div>
	);
}
