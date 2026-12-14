"use client";

/**
 * SHIELD: AI app security — the "AI security" section of an app's Security
 * tab: what the SDK's checks found in the last seven days, each check's mode
 * (monitor by default, enforce opt-in), the output allow-list and canary,
 * per end-user and per-tenant limits, tool permission rules, the RAG tenant
 * field, and the MCP tools waiting for approval. Saving sends the whole
 * policy; the platform checks it again and audits the change. The SDKs pick
 * it up, signed, within a minute.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Panel, ValueTile } from "@/components/(playground)/compliance/parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import {
	AI_SECURITY_CHECKS,
	CHECK_MODES,
	type AiSecurityCheck,
	type AiSecurityPolicy,
	type CheckMode,
	type LimitWindow,
} from "@/lib/platform/ai-security/policy";
import { getRequestHeaders } from "@/utils/api";

type Summary = {
	days: number;
	byCheck: { check: string; kind: string; action: string; events: number }[];
	recent: { eventId: string; occurredAt: string; check: string; kind: string; mode: string; action: string; tool: string; server: string; rules: string; detail: string; count: number; customer: string }[];
};
type Pin = { id: string; server: string; serverVersion: string | null; tool: string; descriptionHash: string; description: string; poisoningScore: number; poisoningRules: string[]; status: string; lastSeenAt: string };

const TH = "px-3 py-2 text-left font-medium";
const TD = "px-3 py-1.5 align-top";
const SELECT = "h-8 rounded-md border border-stone-200 bg-white px-2 text-sm text-stone-900 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100";
const MUTED = "text-xs text-stone-500 dark:text-stone-400";

/** The check names the SDKs report, per policy key. */
const EVENT_CHECK: Record<AiSecurityCheck, string> = {
	indirectInjection: "indirect_injection",
	jailbreak: "jailbreak",
	output: "output",
	toolPermissions: "tool_permission",
	limits: "limits",
	mcp: "mcp",
	rag: "rag",
};

async function call<T>(url: string, init?: RequestInit): Promise<T> {
	const res = await fetch(url, { ...init, headers: getRequestHeaders({ "Content-Type": "application/json" }) });
	const body = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(typeof body?.err === "string" ? body.err : getMessage().AI_SECURITY_REQUEST_FAILED);
	return body.data as T;
}

const lines = (text: string) => text.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
const numberOrNull = (v: string) => (v.trim() === "" ? null : Number(v));

export default function AiSecurityTab({ app }: { app: string }) {
	const m = getMessage();
	const base = `/api/ai-security/apps/${encodeURIComponent(app)}`;
	const [policy, setPolicy] = useState<AiSecurityPolicy | null>(null);
	const [version, setVersion] = useState(0);
	const [summary, setSummary] = useState<Summary | null>(null);
	const [pins, setPins] = useState<Pin[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);
	const [domains, setDomains] = useState("");
	const [rulesText, setRulesText] = useState("{}");
	const [rulesError, setRulesError] = useState(false);
	const [signingKeys, setSigningKeys] = useState<{ keys: Record<string, string>[] } | null>(null);
	const [copied, setCopied] = useState(false);

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const [p, s, t] = await Promise.all([
				call<{ policy: AiSecurityPolicy; version: number; signingKeys?: { keys: Record<string, string>[] } | null }>(base),
				call<Summary>(`${base}/events?days=7`).catch(() => null),
				call<Pin[]>(`${base}/tools`).catch(() => []),
			]);
			setPolicy(p.policy);
			setVersion(p.version);
			setSigningKeys(p.signingKeys ?? null);
			setDomains(p.policy.output.allowedDomains.join("\n"));
			setRulesText(JSON.stringify(p.policy.toolPermissions.rules, null, 2));
			setSummary(s);
			setPins(t);
		} catch (e) {
			setError(e instanceof Error ? e.message : m.AI_SECURITY_REQUEST_FAILED);
		} finally {
			setLoading(false);
		}
	}, [base, m.AI_SECURITY_REQUEST_FAILED]);

	useEffect(() => {
		void load();
	}, [load]);

	const counts = useMemo(() => {
		const out: Record<string, { total: number; enforced: number }> = {};
		for (const row of summary?.byCheck || []) {
			const c = (out[row.check] = out[row.check] || { total: 0, enforced: 0 });
			c.total += row.events;
			if (["blocked", "denied", "stripped", "redacted", "dropped"].includes(row.action)) c.enforced += row.events;
		}
		return out;
	}, [summary]);

	const set = <K extends AiSecurityCheck>(check: K, patch: Partial<AiSecurityPolicy[K]>) =>
		setPolicy((p) => (p ? { ...p, [check]: { ...p[check], ...patch } } : p));
	const setLimit = (scope: "perUser" | "perTenant", key: keyof LimitWindow, value: string) =>
		setPolicy((p) => (p ? { ...p, limits: { ...p.limits, [scope]: { ...p.limits[scope], [key]: numberOrNull(value) } } } : p));

	const save = async () => {
		if (!policy) return;
		let rules: unknown;
		try {
			rules = JSON.parse(rulesText || "{}");
			setRulesError(false);
		} catch {
			setRulesError(true);
			return;
		}
		setSaving(true);
		setNotice(null);
		setError(null);
		try {
			const next = { ...policy, output: { ...policy.output, allowedDomains: lines(domains) }, toolPermissions: { ...policy.toolPermissions, rules } };
			const saved = await call<{ policy: AiSecurityPolicy; version: number; changed: string[] }>(base, { method: "PUT", body: JSON.stringify({ policy: next }) });
			setPolicy(saved.policy);
			setVersion(saved.version);
			setNotice(saved.changed.length ? m.AI_SECURITY_SAVED : m.AI_SECURITY_NO_CHANGES);
		} catch (e) {
			setError(e instanceof Error ? e.message : m.AI_SECURITY_REQUEST_FAILED);
		} finally {
			setSaving(false);
		}
	};

	const jwks = signingKeys ? JSON.stringify(signingKeys) : "";
	const copyKeys = async () => {
		try {
			await navigator.clipboard.writeText(jwks);
			setCopied(true);
			setTimeout(() => setCopied(false), 2000);
		} catch {
			setCopied(false);
		}
	};

	const decide = async (pin: Pin, decision: "approve" | "reject") => {
		try {
			await call(`${base}/tools/${pin.id}`, { method: "POST", body: JSON.stringify({ decision }) });
			setPins((list) => list.map((p) => (p.id === pin.id ? { ...p, status: decision === "approve" ? "approved" : "rejected" } : p)));
		} catch (e) {
			setError(e instanceof Error ? e.message : m.AI_SECURITY_REQUEST_FAILED);
		}
	};

	if (loading) return <div className={`py-10 text-center ${MUTED}`}>{m.AI_SECURITY_LOADING}</div>;
	if (!policy) {
		return (
			<div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
				{error || m.AI_SECURITY_REQUEST_FAILED}{" "}
				<button type="button" className="underline" onClick={() => void load()}>
					{m.AI_SECURITY_RETRY}
				</button>
			</div>
		);
	}

	const pending = pins.filter((p) => p.status === "pending");
	const totalEvents = Object.values(counts).reduce((n, c) => n + c.total, 0);
	const enforcingCount = AI_SECURITY_CHECKS.filter((c) => policy[c].mode === "enforce").length;

	return (
		<div className="space-y-4">
			<p className={MUTED}>{m.AI_SECURITY_INTRO}</p>
			<div className="grid grid-cols-2 gap-3 md:grid-cols-4">
				<ValueTile label={m.AI_SECURITY_TILE_EVENTS(summary?.days || 7)} value={totalEvents.toLocaleString("en-US")} hint={summary ? undefined : m.AI_SECURITY_EVENTS_UNAVAILABLE} />
				<ValueTile label={m.AI_SECURITY_TILE_ENFORCED} value={Object.values(counts).reduce((n, c) => n + c.enforced, 0).toLocaleString("en-US")} />
				<ValueTile label={m.AI_SECURITY_TILE_ENFORCING} value={`${enforcingCount}/${AI_SECURITY_CHECKS.length}`} hint={enforcingCount ? undefined : m.AI_SECURITY_ALL_MONITORING} />
				<ValueTile label={m.AI_SECURITY_TILE_PENDING_TOOLS} value={String(pending.length)} tone={pending.length ? "text-amber-700 dark:text-amber-300" : undefined} />
			</div>

			{error ? <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">{error}</div> : null}
			{notice ? <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200">{notice}</div> : null}

			<Panel
				title={m.AI_SECURITY_SIGNING_TITLE}
				actions={
					jwks ? (
						<Button size="sm" variant="outline" onClick={() => void copyKeys()}>
							{copied ? m.AI_SECURITY_COPIED : m.AI_SECURITY_COPY}
						</Button>
					) : null
				}
			>
				<p className={MUTED}>{m.AI_SECURITY_SIGNING_HINT}</p>
				{jwks ? (
					<pre data-testid="ai-security-jwks" className="mt-2 overflow-x-auto rounded-md bg-stone-100 p-2 font-mono text-xs text-stone-800 dark:bg-stone-800 dark:text-stone-200">
						{jwks}
					</pre>
				) : (
					<p className={`mt-2 ${MUTED}`}>{m.AI_SECURITY_SIGNING_UNAVAILABLE}</p>
				)}
			</Panel>

			<Panel
				title={m.AI_SECURITY_CHECKS_TITLE}
				actions={
					<Button size="sm" onClick={() => void save()} disabled={saving}>
						{saving ? m.AI_SECURITY_SAVING : m.AI_SECURITY_SAVE}
					</Button>
				}
			>
				<div className="overflow-x-auto">
					<table className="w-full text-sm">
						<thead className="text-xs text-stone-500 dark:text-stone-400">
							<tr>
								<th className={TH}>{m.AI_SECURITY_COL_CHECK}</th>
								<th className={TH}>{m.AI_SECURITY_COL_OWASP}</th>
								<th className={TH}>{m.AI_SECURITY_COL_MODE}</th>
								<th className={TH}>{m.AI_SECURITY_COL_ACTION}</th>
								<th className={TH}>{m.AI_SECURITY_COL_EVENTS}</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
							{AI_SECURITY_CHECKS.map((check) => (
								<tr key={check}>
									<td className={TD}>
										<div className="font-medium text-stone-900 dark:text-stone-100">{m.AI_SECURITY_CHECK_LABELS[check]}</div>
										<div className={MUTED}>{m.AI_SECURITY_CHECK_HINTS[check]}</div>
									</td>
									<td className={`${TD} whitespace-nowrap text-stone-600 dark:text-stone-300`}>{m.AI_SECURITY_OWASP[check]}</td>
									<td className={TD}>
										<select
											aria-label={`${m.AI_SECURITY_COL_MODE}: ${m.AI_SECURITY_CHECK_LABELS[check]}`}
											className={SELECT}
											value={policy[check].mode}
											disabled={saving}
											onChange={(e) => set(check, { mode: e.target.value as CheckMode } as never)}
										>
											{CHECK_MODES.map((mode) => (
												<option key={mode} value={mode}>
													{m.AI_SECURITY_MODE_LABELS[mode]}
												</option>
											))}
										</select>
									</td>
									<td className={TD}>
										<ActionSelect check={check} policy={policy} disabled={saving || policy[check].mode !== "enforce"} onChange={(action) => set(check, { action } as never)} />
									</td>
									<td className={`${TD} tabular-nums`}>{(counts[EVENT_CHECK[check]]?.total || 0).toLocaleString("en-US")}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
				<p className={`mt-2 ${MUTED}`}>{m.AI_SECURITY_VERSION(version)}</p>
			</Panel>

			<div className="grid gap-4 lg:grid-cols-2">
				<Panel title={m.AI_SECURITY_OUTPUT_TITLE}>
					<label className="block text-sm font-medium text-stone-800 dark:text-stone-200" htmlFor="aisec-domains">
						{m.AI_SECURITY_ALLOWED_DOMAINS}
					</label>
					<Textarea id="aisec-domains" className="mt-1 font-mono text-xs" rows={4} value={domains} disabled={saving} onChange={(e) => setDomains(e.target.value)} placeholder="docs.example.com&#10;*.example-cdn.com" />
					<p className={`mt-1 ${MUTED}`}>{m.AI_SECURITY_ALLOWED_DOMAINS_HINT}</p>
					<label className="mt-3 block text-sm font-medium text-stone-800 dark:text-stone-200" htmlFor="aisec-canary">
						{m.AI_SECURITY_CANARY}
					</label>
					<Input id="aisec-canary" className="mt-1 font-mono text-xs" value={policy.output.canary || ""} disabled={saving} onChange={(e) => set("output", { canary: e.target.value.trim() || null })} />
					<p className={`mt-1 ${MUTED}`}>{m.AI_SECURITY_CANARY_HINT}</p>
				</Panel>

				<Panel title={m.AI_SECURITY_LIMITS_TITLE}>
					<table className="w-full text-sm">
						<thead className="text-xs text-stone-500 dark:text-stone-400">
							<tr>
								<th className={TH} />
								<th className={TH}>{m.AI_SECURITY_LIMIT_RPM}</th>
								<th className={TH}>{m.AI_SECURITY_LIMIT_TOKENS}</th>
								<th className={TH}>{m.AI_SECURITY_LIMIT_COST}</th>
							</tr>
						</thead>
						<tbody>
							{(["perUser", "perTenant"] as const).map((scope) => (
								<tr key={scope}>
									<td className={`${TD} font-medium text-stone-800 dark:text-stone-200`}>{scope === "perUser" ? m.AI_SECURITY_LIMIT_PER_USER : m.AI_SECURITY_LIMIT_PER_TENANT}</td>
									{(["requestsPerMinute", "tokensPerDay", "costPerDayUsd"] as const).map((key) => (
										<td key={key} className={TD}>
											<Input
												type="number"
												min={0}
												aria-label={`${scope} ${key}`}
												className="h-8 w-28"
												value={policy.limits[scope][key] ?? ""}
												disabled={saving}
												onChange={(e) => setLimit(scope, key, e.target.value)}
												placeholder={m.AI_SECURITY_NO_LIMIT}
											/>
										</td>
									))}
								</tr>
							))}
						</tbody>
					</table>
					<p className={`mt-2 ${MUTED}`}>{m.AI_SECURITY_LIMITS_HINT}</p>
				</Panel>

				<Panel title={m.AI_SECURITY_TOOLS_TITLE}>
					<label className="flex items-center gap-2 text-sm text-stone-800 dark:text-stone-200">
						<input type="checkbox" checked={policy.toolPermissions.defaultDeny} disabled={saving} onChange={(e) => set("toolPermissions", { defaultDeny: e.target.checked })} />
						{m.AI_SECURITY_DEFAULT_DENY}
					</label>
					<label className="mt-3 block text-sm font-medium text-stone-800 dark:text-stone-200" htmlFor="aisec-rules">
						{m.AI_SECURITY_TOOL_RULES}
					</label>
					<Textarea id="aisec-rules" className="mt-1 font-mono text-xs" rows={6} value={rulesText} disabled={saving} onChange={(e) => setRulesText(e.target.value)} />
					<p className={`mt-1 ${rulesError ? "text-xs text-red-700 dark:text-red-300" : MUTED}`}>{rulesError ? m.AI_SECURITY_TOOL_RULES_INVALID : m.AI_SECURITY_TOOL_RULES_HINT}</p>
				</Panel>

				<Panel title={m.AI_SECURITY_RAG_TITLE}>
					<label className="block text-sm font-medium text-stone-800 dark:text-stone-200" htmlFor="aisec-tenant-field">
						{m.AI_SECURITY_TENANT_FIELD}
					</label>
					<Input id="aisec-tenant-field" className="mt-1 font-mono text-xs" value={policy.rag.tenantField} disabled={saving} onChange={(e) => set("rag", { tenantField: e.target.value })} />
					<p className={`mt-1 ${MUTED}`}>{m.AI_SECURITY_TENANT_FIELD_HINT}</p>
					<label className="mt-3 flex items-center gap-2 text-sm text-stone-800 dark:text-stone-200">
						<input type="checkbox" checked={policy.rag.hubness} disabled={saving} onChange={(e) => set("rag", { hubness: e.target.checked })} />
						{m.AI_SECURITY_HUBNESS}
					</label>
					<label className="mt-3 flex items-center gap-2 text-sm text-stone-800 dark:text-stone-200">
						<input type="checkbox" checked={policy.mcp.blockUnknown} disabled={saving} onChange={(e) => set("mcp", { blockUnknown: e.target.checked })} />
						{m.AI_SECURITY_BLOCK_UNKNOWN}
					</label>
				</Panel>
			</div>

			<Panel title={m.AI_SECURITY_MCP_TITLE}>
				{pins.length === 0 ? (
					<p className={MUTED}>{m.AI_SECURITY_MCP_EMPTY}</p>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full text-sm">
							<thead className="text-xs text-stone-500 dark:text-stone-400">
								<tr>
									<th className={TH}>{m.AI_SECURITY_COL_TOOL}</th>
									<th className={TH}>{m.AI_SECURITY_COL_DESCRIPTION}</th>
									<th className={TH}>{m.AI_SECURITY_COL_POISONING}</th>
									<th className={TH}>{m.AI_SECURITY_COL_STATUS}</th>
									<th className={TH} />
								</tr>
							</thead>
							<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
								{pins.map((pin) => (
									<tr key={pin.id}>
										<td className={TD}>
											<div className="font-medium text-stone-900 dark:text-stone-100">{pin.tool}</div>
											<div className={MUTED}>
												{pin.server}
												{pin.serverVersion ? ` ${pin.serverVersion}` : ""} · {pin.descriptionHash.slice(0, 12)}
											</div>
										</td>
										<td className={`${TD} max-w-md whitespace-pre-wrap wrap-break-word text-xs text-stone-700 dark:text-stone-300`}>{pin.description || "—"}</td>
										<td className={`${TD} text-xs`}>
											<span className={pin.poisoningScore >= 0.5 ? "font-semibold text-red-700 dark:text-red-300" : "text-stone-600 dark:text-stone-300"}>{pin.poisoningScore.toFixed(2)}</span>
											{pin.poisoningRules.length ? <div className={MUTED}>{pin.poisoningRules.join(", ")}</div> : null}
										</td>
										<td className={`${TD} text-xs`}>{m.AI_SECURITY_PIN_STATUS[pin.status] || pin.status}</td>
										<td className={`${TD} whitespace-nowrap`}>
											{pin.status !== "approved" ? (
												<Button size="sm" variant="outline" onClick={() => void decide(pin, "approve")}>
													{m.AI_SECURITY_APPROVE}
												</Button>
											) : null}{" "}
											{pin.status !== "rejected" ? (
												<Button size="sm" variant="ghost" onClick={() => void decide(pin, "reject")}>
													{m.AI_SECURITY_REJECT}
												</Button>
											) : null}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</Panel>

			<Panel title={m.AI_SECURITY_RECENT_TITLE}>
				{!summary ? (
					<p className={MUTED}>{m.AI_SECURITY_EVENTS_UNAVAILABLE}</p>
				) : summary.recent.length === 0 ? (
					<p className={MUTED}>{m.AI_SECURITY_RECENT_EMPTY}</p>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full text-sm">
							<thead className="text-xs text-stone-500 dark:text-stone-400">
								<tr>
									<th className={TH}>{m.AI_SECURITY_COL_TIME}</th>
									<th className={TH}>{m.AI_SECURITY_COL_CHECK}</th>
									<th className={TH}>{m.AI_SECURITY_COL_FOUND}</th>
									<th className={TH}>{m.AI_SECURITY_COL_ACTION}</th>
									<th className={TH}>{m.AI_SECURITY_COL_DETAIL}</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
								{summary.recent.map((e) => (
									<tr key={e.eventId}>
										<td className={`${TD} whitespace-nowrap text-xs text-stone-600 dark:text-stone-300`}>{e.occurredAt}</td>
										<td className={`${TD} text-xs`}>{m.AI_SECURITY_EVENT_CHECK_LABELS[e.check] || e.check}</td>
										<td className={`${TD} text-xs`}>
											{m.AI_SECURITY_KIND_LABELS[e.kind] || e.kind}
											{e.count > 1 ? ` ×${e.count}` : ""}
										</td>
										<td className={`${TD} text-xs`}>{m.AI_SECURITY_ACTION_LABELS[e.action] || e.action}</td>
										<td className={`${TD} max-w-md wrap-break-word text-xs text-stone-600 dark:text-stone-300`}>
											{[e.tool, e.server, e.rules, e.detail].filter(Boolean).join(" · ") || "—"}
										</td>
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

function ActionSelect({ check, policy, disabled, onChange }: { check: AiSecurityCheck; policy: AiSecurityPolicy; disabled: boolean; onChange: (action: string) => void }) {
	const m = getMessage();
	const options: Partial<Record<AiSecurityCheck, readonly string[]>> = {
		indirectInjection: ["strip", "block"],
		output: ["redact", "block"],
		rag: ["drop", "block"],
	};
	const list = options[check];
	if (!list) return <span className={MUTED}>{m.AI_SECURITY_FIXED_ACTION[check]}</span>;
	const value = (policy[check] as { action: string }).action;
	return (
		<select aria-label={`${m.AI_SECURITY_COL_ACTION}: ${m.AI_SECURITY_CHECK_LABELS[check]}`} className={SELECT} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
			{list.map((a) => (
				<option key={a} value={a}>
					{m.AI_SECURITY_ACTION_OPTION_LABELS[a]}
				</option>
			))}
		</select>
	);
}
