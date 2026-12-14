"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import type { Person } from "@/lib/platform/agent-authorization/overview";
import type { MatrixService } from "@/lib/platform/agent-authorization/simulate";
import { ACTIONS, RISK_TIERS, type ProfileView, type ToolAction } from "@/lib/platform/agent-authorization/types";
import { Chip, INPUT, MUTED, SECTION_CLASSES, SELECT_CLASSES, callAuthz, day, list, type Service } from "./shared";

// SHIELD: agent authorization — the policy editor: the agent's owner and
// purpose (required), risk, models, destinations, spend limits, run contexts
// and review interval, and its tool grants with action scopes, purpose and
// expiry. Read-only for anyone who may not manage (and in the demo); the
// server validates every field again.

type Draft = {
	ownerUserId: string;
	purpose: string;
	riskTier: string;
	models: string;
	destinations: string;
	dailySpendUsd: string;
	monthlySpendUsd: string;
	environments: string;
	reviewIntervalDays: string;
	requireKnownDelegator: boolean;
	elevationAllowed: boolean;
};

const draftOf = (p: ProfileView | null): Draft => ({
	ownerUserId: p?.ownerUserId ?? "",
	purpose: p?.purpose ?? "",
	riskTier: p?.riskTier ?? "medium",
	models: p?.models.join(", ") ?? "",
	destinations: p?.destinations.join(", ") ?? "",
	dailySpendUsd: p?.dailySpendUsd === null || p?.dailySpendUsd === undefined ? "" : String(p.dailySpendUsd),
	monthlySpendUsd: p?.monthlySpendUsd === null || p?.monthlySpendUsd === undefined ? "" : String(p.monthlySpendUsd),
	environments: p?.environments.join(", ") ?? "production",
	reviewIntervalDays: String(p?.reviewIntervalDays ?? 90),
	requireKnownDelegator: p?.requireKnownDelegator ?? false,
	elevationAllowed: p?.elevationAllowed ?? true,
});

function Field({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<label className="flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
			{label}
			{children}
		</label>
	);
}

function GrantForm({ agentId, services, onDone }: { agentId: string; services: Service[]; onDone: () => void }) {
	const m = getMessage();
	const [resourceId, setResourceId] = useState(services[0]?.id ?? "");
	const [tools, setTools] = useState("");
	// SHIELD: Shield Protect — every tool is a deliberate choice, not the absence of a list.
	const [allTools, setAllTools] = useState(false);
	const [actions, setActions] = useState<ToolAction[]>(["read"]);
	const [purpose, setPurpose] = useState("");
	const [expires, setExpires] = useState("");
	const [busy, setBusy] = useState(false);
	const save = async () => {
		setBusy(true);
		try {
			await callAuthz(`/api/agent-authorization/agents/${agentId}/grants`, {
				method: "POST",
				body: JSON.stringify({ resourceKind: "tool_resource", resourceId, tools: list(tools), allTools: allTools && !list(tools).length, actions, purpose, expiresAt: expires ? new Date(`${expires}T23:59:59Z`).toISOString() : undefined }),
			});
			toast.success(m.AGENT_AUTHZ_SAVED);
			onDone();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="grid gap-2 rounded-md border border-dashed border-stone-300 p-3 md:grid-cols-2 dark:border-stone-700">
			<Field label={m.AGENT_AUTHZ_GRANT_SERVICE}>
				<select className={SELECT_CLASSES} value={resourceId} onChange={(e) => setResourceId(e.target.value)}>
					{services.map((s) => (
						<option key={s.id} value={s.id}>
							{s.name} ({s.slug})
						</option>
					))}
				</select>
			</Field>
			<Field label={m.AGENT_AUTHZ_GRANT_TOOLS}>
				<input className={INPUT} value={tools} disabled={allTools} onChange={(e) => setTools(e.target.value)} />
			</Field>
			<label className="flex items-center gap-2 text-xs text-stone-600 dark:text-stone-300">
				<input type="checkbox" checked={allTools} onChange={(e) => setAllTools(e.target.checked)} />
				{m.AGENT_ACCESS_ALL_TOOLS_OPTION}
			</label>
			<fieldset className="flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
				<legend>{m.AGENT_AUTHZ_GRANT_ACTIONS}</legend>
				<div className="flex gap-3">
					{ACTIONS.map((a) => (
						<label key={a} className="flex items-center gap-1">
							<Checkbox checked={actions.includes(a)} onCheckedChange={(on) => setActions(on ? Array.from(new Set([...actions, a])) : actions.filter((x) => x !== a))} />
							{m.AGENT_AUTHZ_ACTION_LABELS[a]}
						</label>
					))}
				</div>
			</fieldset>
			<Field label={m.AGENT_AUTHZ_GRANT_EXPIRES}>
				<input className={INPUT} type="date" value={expires} onChange={(e) => setExpires(e.target.value)} />
			</Field>
			<div className="md:col-span-2">
				<Field label={m.AGENT_AUTHZ_GRANT_PURPOSE}>
					<input className={INPUT} value={purpose} onChange={(e) => setPurpose(e.target.value)} />
				</Field>
			</div>
			<div>
				<DemoReadOnly>
					<Button size="sm" disabled={busy || !resourceId} onClick={save}>
						{m.AGENT_AUTHZ_SAVE}
					</Button>
				</DemoReadOnly>
			</div>
		</div>
	);
}

export default function PolicyEditor({
	agentId,
	profile,
	grants,
	owners,
	services,
	readOnly,
	onChanged,
}: {
	agentId: string;
	profile: ProfileView | null;
	grants: MatrixService[];
	owners: Person[];
	services: Service[];
	readOnly: boolean;
	onChanged: () => void;
}) {
	const m = getMessage();
	const [d, setD] = useState<Draft>(draftOf(profile));
	const [busy, setBusy] = useState(false);
	const [adding, setAdding] = useState(false);
	const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setD({ ...d, [key]: value });
	const num = (v: string) => (v.trim() === "" ? null : Number(v));

	const save = async () => {
		setBusy(true);
		try {
			await callAuthz(`/api/agent-authorization/agents/${agentId}`, {
				method: "PUT",
				body: JSON.stringify({
					ownerUserId: d.ownerUserId,
					purpose: d.purpose,
					riskTier: d.riskTier,
					models: list(d.models),
					destinations: list(d.destinations),
					dailySpendUsd: num(d.dailySpendUsd),
					monthlySpendUsd: num(d.monthlySpendUsd),
					environments: list(d.environments),
					reviewIntervalDays: Number(d.reviewIntervalDays),
					requireKnownDelegator: d.requireKnownDelegator,
					elevationAllowed: d.elevationAllowed,
				}),
			});
			toast.success(m.AGENT_AUTHZ_SAVED);
			onChanged();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(false);
		}
	};

	const removeGrant = async (grantId: string) => {
		try {
			await callAuthz(`/api/agent-authorization/agents/${agentId}/grants?grantId=${encodeURIComponent(grantId)}`, { method: "DELETE" });
			onChanged();
		} catch (e) {
			toast.error((e as Error).message);
		}
	};

	const ownerOptions = owners.length ? owners : profile ? [{ id: profile.ownerUserId, name: profile.ownerUserId, email: "" }] : [];

	return (
		<div className="flex flex-col gap-4">
			{!profile && <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">{m.AGENT_AUTHZ_NOT_ENROLLED_HINT}</p>}
			<fieldset disabled={readOnly} className={SECTION_CLASSES}>
				<div className="grid gap-3 md:grid-cols-2">
					<Field label={m.AGENT_AUTHZ_FIELD_OWNER}>
						<select className={SELECT_CLASSES} value={d.ownerUserId} onChange={(e) => set("ownerUserId", e.target.value)}>
							<option value="">{m.AGENT_AUTHZ_CHOOSE_OWNER}</option>
							{ownerOptions.map((o) => (
								<option key={o.id} value={o.id}>
									{o.name}
								</option>
							))}
						</select>
					</Field>
					<Field label={m.AGENT_AUTHZ_FIELD_RISK}>
						<select className={SELECT_CLASSES} value={d.riskTier} onChange={(e) => set("riskTier", e.target.value)}>
							{RISK_TIERS.map((r) => (
								<option key={r} value={r}>
									{m.AGENT_AUTHZ_RISK_LABELS[r]}
								</option>
							))}
						</select>
					</Field>
					<div className="md:col-span-2">
						<Field label={m.AGENT_AUTHZ_FIELD_PURPOSE}>
							<textarea className={`${INPUT} h-16 py-1`} value={d.purpose} onChange={(e) => set("purpose", e.target.value)} />
						</Field>
					</div>
					<Field label={m.AGENT_AUTHZ_FIELD_MODELS}>
						<input className={INPUT} value={d.models} onChange={(e) => set("models", e.target.value)} />
					</Field>
					<Field label={m.AGENT_AUTHZ_FIELD_DESTINATIONS}>
						<input className={INPUT} value={d.destinations} onChange={(e) => set("destinations", e.target.value)} />
					</Field>
					<Field label={m.AGENT_AUTHZ_FIELD_DAILY}>
						<input className={INPUT} type="number" min={0} value={d.dailySpendUsd} onChange={(e) => set("dailySpendUsd", e.target.value)} />
					</Field>
					<Field label={m.AGENT_AUTHZ_FIELD_MONTHLY}>
						<input className={INPUT} type="number" min={0} value={d.monthlySpendUsd} onChange={(e) => set("monthlySpendUsd", e.target.value)} />
					</Field>
					<Field label={m.AGENT_AUTHZ_FIELD_ENVIRONMENTS}>
						<input className={INPUT} value={d.environments} onChange={(e) => set("environments", e.target.value)} />
					</Field>
					<Field label={m.AGENT_AUTHZ_FIELD_REVIEW}>
						<input className={INPUT} type="number" min={7} max={365} value={d.reviewIntervalDays} onChange={(e) => set("reviewIntervalDays", e.target.value)} />
					</Field>
					<label className="flex items-center gap-2 text-xs text-stone-700 dark:text-stone-200">
						<Checkbox checked={d.requireKnownDelegator} onCheckedChange={(on) => set("requireKnownDelegator", !!on)} />
						{m.AGENT_AUTHZ_FIELD_KNOWN_DELEGATOR}
					</label>
					<label className="flex items-center gap-2 text-xs text-stone-700 dark:text-stone-200">
						<Checkbox checked={d.elevationAllowed} onCheckedChange={(on) => set("elevationAllowed", !!on)} />
						{m.AGENT_AUTHZ_FIELD_ELEVATION}
					</label>
				</div>
				{!readOnly && (
					<div>
						<DemoReadOnly>
							<Button size="sm" disabled={busy} onClick={save}>
								{profile ? m.AGENT_AUTHZ_SAVE : m.AGENT_AUTHZ_ENROL}
							</Button>
						</DemoReadOnly>
					</div>
				)}
			</fieldset>

			<section className={SECTION_CLASSES}>
				<div className="flex items-center justify-between gap-2">
					<h3 className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.AGENT_AUTHZ_GRANTS}</h3>
					{!readOnly && services.length > 0 && (
						<Button size="sm" variant="outline" onClick={() => setAdding(!adding)}>
							{adding ? m.AGENT_AUTHZ_CANCEL : m.AGENT_AUTHZ_GRANT_ADD}
						</Button>
					)}
				</div>
				<p className={MUTED}>{m.AGENT_AUTHZ_GRANTS_HINT}</p>
				{adding && (
					<GrantForm
						agentId={agentId}
						services={services}
						onDone={() => {
							setAdding(false);
							onChanged();
						}}
					/>
				)}
				{!grants.length && <p className={MUTED}>{m.AGENT_AUTHZ_NO_GRANTS}</p>}
				{grants.map((g) => (
					<div key={g.grantId} className="flex flex-wrap items-start justify-between gap-2 border-t border-stone-100 pt-2 text-xs dark:border-stone-800">
						<div className="flex flex-col gap-1 text-stone-800 dark:text-stone-100">
							<span className="font-medium">{g.name}</span>
							<span className="font-mono">{g.allTools ? m.AGENT_AUTHZ_GRANT_ALL_TOOLS : g.tools.map((t) => t.name).join(", ")}</span>
							<span className="flex flex-wrap gap-1">
								{g.actions.map((a) => (
									<Chip key={a}>{m.AGENT_AUTHZ_ACTION_LABELS[a] ?? a}</Chip>
								))}
								{g.expired ? <Chip tone="bad">{m.AGENT_AUTHZ_GRANT_EXPIRED}</Chip> : g.expiresAt ? <Chip tone="warn">{m.AGENT_AUTHZ_GRANT_EXPIRES_ON(day(g.expiresAt))}</Chip> : null}
								{g.elevationId && <Chip>{m.AGENT_AUTHZ_GRANT_ELEVATION}</Chip>}
							</span>
							{g.purpose && <span className={MUTED}>{g.purpose}</span>}
						</div>
						{!readOnly && (
							<DemoReadOnly>
								<Button size="sm" variant="ghost" onClick={() => removeGrant(g.grantId)}>
									{m.AGENT_AUTHZ_GRANT_REMOVE}
								</Button>
							</DemoReadOnly>
						)}
					</div>
				))}
			</section>
		</div>
	);
}
