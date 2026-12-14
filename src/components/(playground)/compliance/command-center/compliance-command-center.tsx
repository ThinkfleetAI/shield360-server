"use client";

/**
 * SHIELD: business command centers — Compliance & Risk.
 *
 * The Compliance & Risk workspace's home, for risk, legal and audit staff:
 * how ready each framework is, the high risks, holds and audits, what needs a
 * decision now (approve or reject an AI app, assign a late finding, request
 * evidence before an audit, place or release a legal hold) and four questions
 * answered in plain words — who uses AI, whether it does what it should,
 * whether it gains access it should not, and whether people use the proper
 * accounts. Detection data Security owns is shown as counts, with no way into
 * Security's pages. An Auditor reads everything and changes nothing. Every
 * action calls the route the Compliance pages use, which checks permissions
 * itself.
 */

import Link from "next/link";
import { useState } from "react";
import { Gavel } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import {
	AttentionQueue,
	ErrorFrame,
	FigureList,
	InlineForm,
	LoadingFrame,
	PartialNote,
	QuestionSection,
	RefreshButton,
	SetupChecklist,
	StatStrip,
	formatDay,
	formatPercent,
	useOpenForm,
	type AttentionEntry,
	type StatItem,
} from "@/components/(playground)/command-center/frame/business-parts";
import { callJson, useCommandCenter } from "@/components/(playground)/command-center/frame/use-command-center";
import getMessage from "@/constants/messages";
import type { ComplianceAppItem, ComplianceAuditItem, ComplianceCommandCenter as Data, ComplianceFindingItem, ComplianceHoldItem } from "@/lib/platform/command-center/types";

const HEADER_TONE = "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";
const MUTED = "text-stone-500 dark:text-stone-400";
const LINK_BUTTON =
	"inline-flex items-center rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm font-semibold text-stone-700 shadow-xs hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200 dark:hover:bg-stone-800";
const DEFAULT_FRAMEWORK = "iso_42001";

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

function AppActions({ app, onDone }: { app: ComplianceAppItem; onDone: () => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
	const decide = async (decision: "approve" | "reject") => {
		setBusy(decision);
		const res = await callJson("/api/governance/inventory/asset", "PUT", { key: app.key, statusOverride: decision === "approve" ? "exception" : "rejected" });
		setBusy(null);
		if (!res.ok) return toast.error(res.err || m.CC_ACTION_FAILED);
		toast.success(decision === "approve" ? m.CC_CMP_ACT_APPROVED : m.CC_CMP_ACT_REJECTED);
		onDone();
	};
	return (
		<>
			<Button size="xs" color="secondary" isLoading={busy === "approve"} isDisabled={!!busy} onPress={() => decide("approve")}>
				{m.CC_CMP_ACT_APPROVE}
			</Button>
			<Button size="xs" color="secondary-destructive" isLoading={busy === "reject"} isDisabled={!!busy} onPress={() => decide("reject")}>
				{m.CC_CMP_ACT_REJECT}
			</Button>
		</>
	);
}

/** Owner and due date, for a late finding (assign) or a new one asking for evidence (request). */
function OwnerDueForm({ onSubmit, onCancel, submitLabel }: { onSubmit: (owner: string, due: string) => Promise<string | null>; onCancel: () => void; submitLabel: string }) {
	const m = getMessage();
	const [owner, setOwner] = useState("");
	const [due, setDue] = useState(inDays(14));
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	return (
		<InlineForm
			busy={busy}
			error={error}
			onCancel={onCancel}
			submitLabel={submitLabel}
			onSubmit={async () => {
				setBusy(true);
				setError(await onSubmit(owner.trim(), due));
				setBusy(false);
			}}
		>
			<Input size="sm" label={m.CC_CMP_ACT_OWNER} value={owner} onChange={setOwner} />
			<Input size="sm" label={m.CC_CMP_ACT_DUE} type="date" value={due} onChange={setDue} />
		</InlineForm>
	);
}

function findingEntry(f: ComplianceFindingItem, data: Data, form: ReturnType<typeof useOpenForm>, refresh: () => void): AttentionEntry {
	const m = getMessage();
	const id = `finding:${f.id}`;
	return {
		id,
		severity: f.severity === "critical" || f.severity === "high" ? "high" : "medium",
		title: m.CC_CMP_ATTN_FINDING(f.title),
		detail: m.CC_CMP_ATTN_FINDING_DETAIL(formatDay(f.dueDate), f.owner),
		// SHIELD: drill-down — each entry opens its own record.
		href: `/compliance/findings?${new URLSearchParams({ finding: f.id }).toString()}`,
		actions: data.can.manageFindings ? (
			<Button size="xs" color="secondary" onPress={() => form.toggle(id)}>
				{m.CC_CMP_ACT_ASSIGN}
			</Button>
		) : null,
		form:
			form.open === id ? (
				<OwnerDueForm
					submitLabel={m.CC_CMP_ACT_ASSIGN}
					onCancel={form.close}
					onSubmit={async (owner, due) => {
						const res = await callJson(`/api/governance/findings/${encodeURIComponent(f.id)}`, "PATCH", { action: "update", ...(owner ? { owner } : {}), dueDate: due });
						if (!res.ok) return res.err || m.CC_ACTION_FAILED;
						toast.success(m.CC_CMP_ACT_ASSIGNED);
						form.close();
						refresh();
						return null;
					}}
				/>
			) : null,
	};
}

function auditEntry(a: ComplianceAuditItem, data: Data, form: ReturnType<typeof useOpenForm>, refresh: () => void): AttentionEntry {
	const m = getMessage();
	const id = `audit:${a.id}`;
	return {
		id,
		severity: a.gaps > 0 ? "high" : "low",
		title: m.CC_CMP_ATTN_AUDIT(a.title, formatDay(a.plannedDate)),
		detail: a.gaps > 0 ? m.CC_CMP_ATTN_AUDIT_GAPS(a.frameworkName, a.gaps) : m.CC_CMP_ATTN_AUDIT_READY(a.frameworkName),
		href: `/compliance/internal-audits?${new URLSearchParams({ audit: a.id }).toString()}`,
		actions:
			data.can.manageFindings && a.gaps > 0 ? (
				<Button size="xs" color="secondary" onPress={() => form.toggle(id)}>
					{m.CC_CMP_ACT_REQUEST}
				</Button>
			) : null,
		form:
			form.open === id ? (
				<OwnerDueForm
					submitLabel={m.CC_CMP_ACT_REQUEST}
					onCancel={form.close}
					onSubmit={async (owner, due) => {
						const res = await callJson("/api/governance/findings", "POST", {
							source: "manual",
							title: m.CC_CMP_ACT_REQUEST_TITLE(a.title),
							description: m.CC_CMP_ACT_REQUEST_DESCRIPTION(a.gapControls.join(", ")),
							severity: "medium",
							owner,
							dueDate: due,
							framework: a.framework,
							controlIds: a.gapControls,
						});
						if (!res.ok) return res.err || m.CC_ACTION_FAILED;
						toast.success(m.CC_CMP_ACT_REQUESTED);
						form.close();
						refresh();
						return null;
					}}
				/>
			) : null,
	};
}

function attentionOf(data: Data, form: ReturnType<typeof useOpenForm>, refresh: () => void): AttentionEntry[] {
	const m = getMessage();
	const entries: AttentionEntry[] = [];
	for (const a of data.attention.audits.filter((x) => x.gaps > 0)) entries.push(auditEntry(a, data, form, refresh));
	for (const app of data.attention.apps) {
		entries.push({
			id: `app:${app.key}`,
			severity: app.isNew || app.people >= 10 ? "high" : "medium",
			title: app.isNew ? m.CC_CMP_ATTN_APP_NEW(app.name) : m.CC_CMP_ATTN_APP(app.name),
			detail: m.CC_CMP_ATTN_APP_DETAIL(m.CC_CMP_ASSET_TYPES[app.type] ?? app.type, app.people),
			href: "/compliance/ai-inventory",
			actions: data.can.decideApps ? <AppActions app={app} onDone={refresh} /> : null,
		});
	}
	for (const f of data.attention.findings) entries.push(findingEntry(f, data, form, refresh));
	for (const r of data.attention.risks) {
		entries.push({ id: `risk:${r.id}`, severity: r.level === "critical" ? "high" : "medium", title: m.CC_CMP_ATTN_RISK(r.title), detail: m.CC_CMP_ATTN_RISK_DETAIL(r.level), href: `/compliance/risk-register?${new URLSearchParams({ risk: r.id }).toString()}` });
	}
	if (data.attention.pendingRequests > 0) entries.push({ id: "requests", severity: "medium", title: m.CC_CMP_ATTN_REQUESTS(data.attention.pendingRequests), href: "/compliance/ai-requests" });
	if (data.attention.reviewDue > 0) entries.push({ id: "reviews", severity: "low", title: m.CC_CMP_ATTN_REVIEWS(data.attention.reviewDue), href: "/compliance/findings" });
	for (const a of data.attention.audits.filter((x) => x.gaps === 0)) entries.push(auditEntry(a, data, form, refresh));
	return entries;
}

function statsOf(data: Data): StatItem[] {
	const m = getMessage();
	const known = data.frameworks.filter((f) => f.readiness !== null);
	const met = known.reduce((n, f) => n + f.met, 0);
	const applicable = known.reduce((n, f) => n + f.met + f.gap + f.noEvidence, 0);
	const readiness = applicable ? met / applicable : null;
	const day = known[0]?.day;
	return [
		{
			id: "readiness",
			label: m.CC_CMP_TILE_READINESS,
			value: readiness === null ? "—" : formatPercent(readiness),
			caption: day ? m.CC_CMP_TILE_READINESS_CAPTION(formatDay(day)) : m.CC_CMP_TILE_READINESS_NONE,
			meter: readiness === null ? null : Math.round(readiness * 100),
		},
		{
			id: "risks",
			label: m.CC_CMP_TILE_RISKS,
			value: data.posture.highRisks === null ? "—" : String(data.posture.highRisks),
			caption: data.posture.highRisks === null ? m.CC_NO_PERMISSION : m.CC_CMP_TILE_RISKS_CAPTION,
			tone: data.posture.highRisks ? "danger" : "default",
		},
		{ id: "holds", label: m.CC_CMP_TILE_HOLDS, value: String(data.posture.activeHolds), caption: m.CC_CMP_TILE_HOLDS_CAPTION },
		{ id: "audits", label: m.CC_CMP_TILE_AUDITS, value: String(data.posture.auditsDue), caption: m.CC_CMP_TILE_AUDITS_CAPTION },
		{ id: "findings", label: m.CC_CMP_TILE_FINDINGS, value: String(data.posture.overdueFindings), caption: m.CC_CMP_TILE_FINDINGS_CAPTION, tone: data.posture.overdueFindings ? "warning" : "default" },
	];
}

function Frameworks({ data }: { data: Data }) {
	const m = getMessage();
	if (!data.frameworks.length) return null;
	return (
		<section className="rounded-xl border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900" aria-labelledby="cc-frameworks">
			<div className="flex items-center justify-between gap-2">
				<h2 id="cc-frameworks" className="text-sm font-semibold text-stone-900 dark:text-stone-50">
					{m.CC_CMP_FRAMEWORKS}
				</h2>
				<Link href="/compliance/controls" className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
					{m.CC_SECTION_DETAILS}
				</Link>
			</div>
			<ul className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
				{data.frameworks.map((f) => {
					const pct = f.readiness === null ? null : Math.round(f.readiness * 100);
					return (
						<li key={f.id} className="rounded-lg border border-stone-100 dark:border-stone-800">
							{/* SHIELD: drill-down — a framework opens its controls, each down to its checks and evidence. */}
							<Link href={`/compliance/controls?${new URLSearchParams({ framework: f.id }).toString()}`} className="block rounded-lg p-3 hover:bg-stone-50 dark:hover:bg-stone-900">
							<div className="flex items-center justify-between gap-2 text-sm">
								<span className="truncate font-medium text-stone-800 dark:text-stone-200">{f.name}</span>
								<span className="tabular-nums font-semibold text-stone-900 dark:text-stone-50">{pct === null ? "—" : `${pct}%`}</span>
							</div>
							<div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-stone-100 dark:bg-stone-800" aria-hidden="true">
								<div className={`h-full rounded-full ${pct !== null && pct >= 80 ? "bg-emerald-500" : pct !== null && pct >= 50 ? "bg-amber-500" : "bg-red-500"}`} style={{ width: `${pct ?? 0}%` }} />
							</div>
							<p className={`mt-1 text-xs ${MUTED}`}>{m.CC_CMP_FRAMEWORK_DETAIL(f.met, f.gap, f.noEvidence)}</p>
							</Link>
						</li>
					);
				})}
			</ul>
		</section>
	);
}

function Holds({ data, refresh }: { data: Data; refresh: () => void }) {
	const m = getMessage();
	const form = useOpenForm();
	const [name, setName] = useState("");
	const [reference, setReference] = useState("");
	const [people, setPeople] = useState("");
	const [reason, setReason] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	if (data.holds === null) {
		return (
			<QuestionSection id="holds" question={m.CC_CMP_HOLDS} href="/compliance/legal-holds">
				<p className={`text-sm ${MUTED}`}>{data.can.readOnly ? m.CC_READ_ONLY_NOTE : m.CC_CMP_HOLDS_NO_ACCESS}</p>
			</QuestionSection>
		);
	}
	const place = async () => {
		setBusy(true);
		setError(null);
		const custodians = people
			.split(",")
			.map((p) => p.trim())
			.filter(Boolean)
			.map((p) => ({ type: "person", name: p }));
		const res = await callJson("/api/compliance/legal-holds", "POST", { name, reference: reference || undefined, custodians });
		setBusy(false);
		if (!res.ok) return setError(res.err || m.CC_ACTION_FAILED);
		toast.success(m.CC_CMP_ACT_PLACED);
		setName("");
		setReference("");
		setPeople("");
		form.close();
		refresh();
	};
	const release = async (hold: ComplianceHoldItem) => {
		setBusy(true);
		setError(null);
		const res = await callJson(`/api/compliance/legal-holds/${encodeURIComponent(hold.id)}/release`, "POST", { reason });
		setBusy(false);
		if (!res.ok) return setError(res.err || m.CC_ACTION_FAILED);
		toast.success(m.CC_CMP_ACT_RELEASED);
		setReason("");
		form.close();
		refresh();
	};
	return (
		<QuestionSection id="holds" question={m.CC_CMP_HOLDS} href="/compliance/legal-holds">
			{data.holds.length ? (
				<ul className="space-y-2">
					{data.holds.map((h) => (
						<li key={h.id} className="text-sm">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<div>
									<p className="font-medium text-stone-900 dark:text-stone-100">
										{h.name}
										{h.reference ? <span className={`ml-2 text-xs ${MUTED}`}>{h.reference}</span> : null}
									</p>
									<p className={`text-xs ${MUTED}`}>{m.CC_CMP_HOLD_DETAIL(h.custodians, formatDay(h.createdAt))}</p>
								</div>
								{data.can.releaseHold ? (
									<Button size="xs" color="secondary" onPress={() => form.toggle(`release:${h.id}`)}>
										{m.CC_CMP_ACT_RELEASE}
									</Button>
								) : null}
							</div>
							{form.open === `release:${h.id}` ? (
								<div className="mt-2">
									<InlineForm busy={busy} error={error} onCancel={form.close} onSubmit={() => release(h)} submitLabel={m.CC_CMP_ACT_RELEASE}>
										<Input size="sm" label={m.CC_CMP_ACT_RELEASE_REASON} value={reason} onChange={setReason} isRequired />
									</InlineForm>
								</div>
							) : null}
						</li>
					))}
				</ul>
			) : (
				<p className={`text-sm ${MUTED}`}>{m.CC_CMP_HOLDS_EMPTY}</p>
			)}
			{data.can.placeHold ? (
				<div className="mt-3">
					{form.open === "place" ? (
						<InlineForm busy={busy} error={error} onCancel={form.close} onSubmit={place} submitLabel={m.CC_CMP_ACT_PLACE}>
							<Input size="sm" label={m.CC_CMP_ACT_HOLD_NAME} value={name} onChange={setName} isRequired />
							<Input size="sm" label={m.CC_CMP_ACT_HOLD_REFERENCE} value={reference} onChange={setReference} />
							<Input size="sm" label={m.CC_CMP_ACT_HOLD_PEOPLE} value={people} onChange={setPeople} isRequired />
						</InlineForm>
					) : (
						<Button size="sm" color="secondary" onPress={() => form.toggle("place")}>
							{m.CC_CMP_ACT_PLACE}
						</Button>
					)}
				</div>
			) : null}
		</QuestionSection>
	);
}

function Questions({ data }: { data: Data }) {
	const m = getMessage();
	const usage = data.usage;
	const behavior = data.behavior;
	const access = data.access;
	const accounts = data.accounts;
	const stopped = behavior ? behavior.dataBlocked + behavior.dataRedacted + behavior.injectionBlocked : 0;
	return (
		<div className="grid gap-4 lg:grid-cols-2">
			<QuestionSection
				id="who"
				question={m.CC_CMP_Q_WHO}
				href="/compliance/ai-inventory"
				state={usage ? "ready" : "unavailable"}
				answer={usage ? m.CC_CMP_Q_WHO_ANSWER(usage.people) : undefined}
				caption={m.CC_CMP_Q_WHO_CAPTION}
			>
				{usage ? (
					<>
						<div className="mb-3 flex flex-wrap gap-2">
							{(["tools", "agents", "apps", "models", "mcpServers"] as const).map((k) => (
								<Badge key={k} size="sm" type="modern">
									{`${m.CC_CMP_Q_WHO_COUNTS[k]}: ${usage[k]}`}
								</Badge>
							))}
						</div>
						{usage.top.length ? <p className={`mb-1 text-xs font-medium ${MUTED}`}>{m.CC_CMP_Q_WHO_TOP}</p> : null}
						<FigureList rows={usage.top.map((t) => ({ key: t.key, label: t.name, href: `/compliance/ai-inventory?${new URLSearchParams({ q: t.name }).toString()}`, value: m.CC_CMP_Q_WHO_PEOPLE(t.people), extra: <span className={`text-xs ${MUTED}`}>{m.CC_CMP_ASSET_TYPES[t.type] ?? t.type}</span> }))} />
					</>
				) : null}
			</QuestionSection>

			<QuestionSection id="doing" question={m.CC_CMP_Q_DOING} state={behavior ? "ready" : "unavailable"} answer={behavior ? m.CC_CMP_Q_DOING_ANSWER(stopped) : undefined} caption={m.CC_CMP_Q_DOING_CAPTION}>
				{behavior ? (
					<FigureList
						rows={(Object.keys(m.CC_CMP_Q_DOING_ROWS) as (keyof typeof m.CC_CMP_Q_DOING_ROWS)[])
							.filter((k) => behavior[k] !== null)
							.map((k) => ({ key: k, label: m.CC_CMP_Q_DOING_ROWS[k], value: String(behavior[k] ?? 0) }))}
					/>
				) : null}
			</QuestionSection>

			<QuestionSection id="access" question={m.CC_CMP_Q_ACCESS} state={access ? "ready" : "unavailable"} answer={access ? m.CC_CMP_Q_ACCESS_ANSWER(access.overPrivileged) : undefined} caption={m.CC_CMP_Q_ACCESS_CAPTION}>
				{access ? (
					<>
						<FigureList rows={(Object.keys(m.CC_CMP_Q_ACCESS_ROWS) as (keyof typeof m.CC_CMP_Q_ACCESS_ROWS)[]).map((k) => ({ key: k, label: m.CC_CMP_Q_ACCESS_ROWS[k], value: String(access[k]) }))} />
						{access.newConnectors.length ? (
							<>
								<p className={`mb-1 mt-3 text-xs font-medium ${MUTED}`}>{m.CC_CMP_Q_ACCESS_NEW}</p>
								<FigureList rows={access.newConnectors.map((c) => ({ key: c.key, label: c.name, value: m.CC_CMP_ASSET_TYPES[c.type] ?? c.type }))} />
							</>
						) : null}
					</>
				) : null}
			</QuestionSection>

			<QuestionSection id="accounts" question={m.CC_CMP_Q_ACCOUNTS} state={accounts ? "ready" : "unavailable"} answer={accounts ? m.CC_CMP_Q_ACCOUNTS_ANSWER(accounts.riskPeople) : undefined} caption={m.CC_CMP_Q_ACCOUNTS_CAPTION}>
				{accounts ? (
					accounts.total ? (
						<>
							<FigureList rows={(Object.keys(m.CC_CMP_Q_ACCOUNTS_ROWS) as (keyof typeof m.CC_CMP_Q_ACCOUNTS_ROWS)[]).map((k) => ({ key: k, label: m.CC_CMP_Q_ACCOUNTS_ROWS[k], value: String(accounts[k]), href: accountRowHref(k) }))} />
							{accounts.tools.length ? (
								<ul className={`mt-3 space-y-1 text-xs ${MUTED}`}>
									{accounts.tools.map((t) => (
										<li key={t.tool}>{m.CC_CMP_Q_ACCOUNTS_TOOL(t.tool, t.personal, t.otherOrg)}</li>
									))}
								</ul>
							) : null}
						</>
					) : (
						<p className={`text-sm ${MUTED}`}>{m.CC_CMP_Q_NO_DATA}</p>
					)
				) : null}
			</QuestionSection>
		</div>
	);
}

export function ComplianceCommandCenterView({ data, refresh }: { data: Data; refresh: () => void }) {
	const m = getMessage();
	const form = useOpenForm();
	return (
		<>
			<PartialNote parts={data.unavailable} />
			{data.can.readOnly ? null : (
				<SetupChecklist
					steps={[
						{ id: "inventory", done: data.setup.inventory, label: m.CC_CMP_SETUP_INVENTORY, href: "/compliance/ai-inventory" },
						{ id: "frameworks", done: data.setup.frameworks, label: m.CC_CMP_SETUP_FRAMEWORKS, href: "/compliance/controls" },
						{ id: "findings", done: data.setup.findings, label: m.CC_CMP_SETUP_FINDINGS, href: "/compliance/findings" },
						{ id: "audits", done: data.setup.audits, label: m.CC_CMP_SETUP_AUDITS, href: "/compliance/internal-audits" },
					]}
				/>
			)}
			<StatStrip items={statsOf(data)} />
			<Frameworks data={data} />
			<AttentionQueue entries={attentionOf(data, form, refresh)} readOnly={data.can.readOnly} />
			<Questions data={data} />
			<Holds data={data} refresh={refresh} />
		</>
	);
}

/** SHIELD: drill-down (C5) — an account kind opens the AI interactions made from it (otherOrg has no filter of its own: none). */
export function accountRowHref(kind: string): string | null {
	return kind === "company" || kind === "personal" || kind === "unknown" ? `/compliance/ai-interactions?${new URLSearchParams({ account: kind }).toString()}` : null;
}

export default function ComplianceCommandCenter() {
	const m = getMessage();
	const { data, error, loading, updatedAt, refresh } = useCommandCenter<Data>("/api/compliance/command-center");
	let body: React.ReactNode;
	if (data) body = <ComplianceCommandCenterView data={data} refresh={refresh} />;
	else if (error) body = <ErrorFrame onRetry={refresh} />;
	else body = <LoadingFrame />;
	const framework = data?.frameworks.find((f) => f.id === DEFAULT_FRAMEWORK)?.id ?? data?.frameworks[0]?.id ?? DEFAULT_FRAMEWORK;
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow="Compliance"
				title={m.CC_CMP_TITLE}
				description={m.CC_CMP_DESCRIPTION}
				icon={<Gavel className="h-4 w-4" />}
				tone={HEADER_TONE}
				actions={
					<div className="flex flex-wrap items-center gap-2">
						{data?.can.exportEvidence ? (
							<span className="flex items-center gap-2" title={m.CC_CMP_EXPORT_HINT}>
								<a href={`/api/governance/evidence-package?framework=${encodeURIComponent(framework)}&format=pdf`} className={LINK_BUTTON}>
									{m.CC_CMP_EXPORT_PDF}
								</a>
								<a href={`/api/governance/evidence-package?framework=${encodeURIComponent(framework)}`} className={LINK_BUTTON}>
									{m.CC_CMP_EXPORT_ZIP}
								</a>
							</span>
						) : null}
						<RefreshButton loading={loading} updatedAt={updatedAt} onRefresh={refresh} />
					</div>
				}
			/>
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">{body}</div>
		</div>
	);
}
