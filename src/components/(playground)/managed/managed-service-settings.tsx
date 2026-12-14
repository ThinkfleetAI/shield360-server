"use client";

// SHIELD: managed services — Settings → Managed service. Let a monitoring
// provider's named staff read the organisation's alerts, cases, analyst
// findings, costs and inventory and report findings, until a date; change
// who and until when; revoke. The server enforces all of it on every
// request; this only offers what the routes would accept.

import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";
// SHIELD: managed tiers — the tier, response targets and pre-approved playbooks.
import ManagedPlaybooks from "@/components/(playground)/managed/managed-playbooks";
// SHIELD: managed relay.
import ManagedRelaySettings from "@/components/(playground)/managed/managed-relay-settings";

type Tier = "watch" | "guard" | "guard_plus";
type Severity = "critical" | "high" | "medium" | "low";
type Target = { minutes: number; businessHours: boolean } | null;
type Targets = Record<Severity, Target>;
const TIERS: Tier[] = ["watch", "guard", "guard_plus"];
const SEVERITIES: Severity[] = ["critical", "high", "medium", "low"];

type Staff = { email: string; name: string | null; status: "active" | "pending"; joinedAt: string | null; lastAccessAt: string | null };
type Grant = {
	id: string;
	providerKey: string;
	providerName: string;
	status: "active" | "expired" | "revoked";
	expiresAt: string;
	createdAt: string;
	revokedAt: string | null;
	staff: Staff[];
	tier?: Tier;
	responseTargets?: Targets;
	responseTargetOverrides?: Partial<Targets> | null;
};
type Provider = { key: string; name: string; emailDomains: string[] };
type View = { grants: Grant[]; providers: Provider[]; maxDays: number; maxStaff: number; latestExpiry: string };

const day = (value: string) => formatDateTime(value, { dateStyle: "medium" });

function tomorrow(): string {
	const now = new Date();
	return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString().slice(0, 10);
}

/** Addresses from a box where they are separated by commas, spaces or lines. */
const emailsIn = (text: string) =>
	text
		.split(/[\s,;]+/)
		.map((e) => e.trim())
		.filter(Boolean);

const STATUS_TONE: Record<Grant["status"], string> = {
	active: "border-emerald-300 text-emerald-700 dark:border-emerald-900 dark:text-emerald-300",
	expired: "border-amber-300 text-amber-700 dark:border-amber-900 dark:text-amber-300",
	revoked: "border-red-300 text-red-700 dark:border-red-900 dark:text-red-300",
};

async function send(url: string, method: string, body?: unknown): Promise<{ ok: boolean; err?: string }> {
	try {
		const response = await fetch(url, {
			method,
			headers: { ...getRequestHeaders({}), "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const parsed = (await response.json().catch(() => null)) as { err?: string } | null;
		return { ok: response.ok, err: parsed?.err };
	} catch {
		return { ok: false };
	}
}

/** "4 h (round the clock)", or "No target". */
export function targetText(target: Target): string {
	const m = getMessage();
	return target ? m.MANAGED_TARGET_SUMMARY(m.MANAGED_DURATION(target.minutes), target.businessHours) : m.MANAGED_TARGET_NONE;
}

/** The grant's tier and response targets: change the tier, or the minutes per severity. */
function TierAndTargets({ grant, editable, onSave, busy }: { grant: Grant; editable: boolean; onSave: (body: Record<string, unknown>, done: string) => Promise<void>; busy: boolean }) {
	const m = getMessage();
	const tier = grant.tier ?? "watch";
	const [nextTier, setNextTier] = useState<Tier>(tier);
	const [draft, setDraft] = useState<Targets | null>(null);
	const targets = draft ?? grant.responseTargets ?? { critical: null, high: null, medium: null, low: null };
	const set = (severity: Severity, target: Target) => setDraft({ ...targets, [severity]: target });
	return (
		<div className="flex flex-col gap-2 rounded-md bg-stone-50 p-2 dark:bg-stone-900/40" data-testid="managed-tier">
			<div className="flex flex-wrap items-end gap-2">
				<div className="flex flex-col gap-1">
					<Label className="text-xs">{m.MANAGED_TIER_FIELD}</Label>
					<Select value={nextTier} onValueChange={(v) => setNextTier(v as Tier)} disabled={!editable || busy}>
						<SelectTrigger className="h-8 w-[160px] text-xs" aria-label={m.MANAGED_TIER_FIELD}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{TIERS.map((t) => (
								<SelectItem key={t} value={t} className="text-xs">
									{m.MANAGED_TIER_LABEL[t]}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
				{editable ? (
					<Button size="sm" variant="outline" className="h-8 text-xs" disabled={busy || nextTier === tier} onClick={() => void onSave({ tier: nextTier }, m.MANAGED_TIER_CHANGED)}>
						{m.MANAGED_TIER_SAVE}
					</Button>
				) : null}
			</div>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_TIER_DESCRIPTION[tier]}</p>
			<p className="text-xs font-medium text-stone-900 dark:text-stone-100">{m.MANAGED_TARGETS_TITLE}</p>
			{tier === "watch" ? (
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_TARGETS_WATCH}</p>
			) : (
				<>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_TARGETS_HINT}</p>
					<ul className="flex flex-col gap-1 text-xs">
						{SEVERITIES.map((severity) => {
							const target = targets[severity];
							return (
								<li key={severity} className="flex flex-wrap items-center gap-2">
									<span className="w-16 font-medium text-stone-900 dark:text-stone-100">{m.MANAGED_SEVERITY_NAMES[severity]}</span>
									{editable ? (
										<>
											<label className="flex items-center gap-1">
												<input type="checkbox" checked={!target} onChange={(e) => set(severity, e.target.checked ? null : { minutes: 240, businessHours: false })} />
												{m.MANAGED_TARGET_NONE}
											</label>
											{target ? (
												<>
													<Input
														type="number"
														min={5}
														aria-label={`${m.MANAGED_SEVERITY_NAMES[severity]} ${m.MANAGED_TARGET_MINUTES}`}
														value={target.minutes}
														onChange={(e) => set(severity, { ...target, minutes: Math.round(Number(e.target.value) || 0) })}
														className="h-7 w-[100px] text-xs"
													/>
													<span className="text-stone-500 dark:text-stone-400">{m.MANAGED_TARGET_MINUTES}</span>
													<label className="flex items-center gap-1">
														<input type="checkbox" checked={target.businessHours} onChange={(e) => set(severity, { ...target, businessHours: e.target.checked })} />
														{m.MANAGED_TARGET_BUSINESS_HOURS}
													</label>
												</>
											) : null}
										</>
									) : null}
									<span className="text-stone-500 dark:text-stone-400">{targetText(target)}</span>
								</li>
							);
						})}
					</ul>
					{editable ? (
						<div className="flex flex-wrap gap-2">
							<Button
								size="sm"
								variant="outline"
								className="h-7 text-xs"
								disabled={busy || !draft || SEVERITIES.some((sv) => !!draft[sv] && draft[sv]!.minutes < 5)}
								onClick={() => void onSave({ responseTargets: draft }, m.MANAGED_TARGETS_SAVED).then(() => setDraft(null))}
							>
								{m.MANAGED_TARGETS_SAVE}
							</Button>
							{grant.responseTargetOverrides ? (
								<Button size="sm" variant="ghost" className="h-7 text-xs" disabled={busy} onClick={() => void onSave({ responseTargets: null }, m.MANAGED_TARGETS_SAVED).then(() => setDraft(null))}>
									{m.MANAGED_TARGETS_RESET}
								</Button>
							) : null}
						</div>
					) : null}
				</>
			)}
		</div>
	);
}

function GrantCard({ grant, view, onChanged }: { grant: Grant; view: View; onChanged: () => Promise<void> }) {
	const m = getMessage();
	const [addEmail, setAddEmail] = useState("");
	const [expiresOn, setExpiresOn] = useState("");
	const [busy, setBusy] = useState(false);
	const minDay = useMemo(() => tomorrow(), []);
	const editable = grant.status !== "revoked";

	const change = async (body: Record<string, unknown>, done: string) => {
		setBusy(true);
		const result = await send(`/api/managed/grants/${grant.id}`, "PATCH", body);
		setBusy(false);
		if (!result.ok) {
			toast.error(result.err || m.MANAGED_SAVE_FAILED, { id: "managed-grant" });
			return;
		}
		toast.success(done, { id: "managed-grant" });
		setAddEmail("");
		setExpiresOn("");
		await onChanged();
	};

	const revoke = async () => {
		if (!window.confirm(m.MANAGED_REVOKE_CONFIRM(grant.providerName))) return;
		setBusy(true);
		const result = await send(`/api/managed/grants/${grant.id}`, "DELETE");
		setBusy(false);
		if (!result.ok) {
			toast.error(result.err || m.MANAGED_SAVE_FAILED, { id: "managed-grant" });
			return;
		}
		toast.success(m.MANAGED_REVOKED, { id: "managed-grant" });
		await onChanged();
	};

	return (
		<li className="flex flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800" data-testid="managed-grant">
			<div className="flex flex-wrap items-center gap-2">
				<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{grant.providerName}</span>
				<Badge variant="outline" className={`h-5 px-2 text-[11px] ${STATUS_TONE[grant.status]}`}>
					{m.MANAGED_GRANT_STATUS[grant.status]}
				</Badge>
				<Badge variant="outline" className="h-5 px-2 text-[11px]" data-testid="managed-grant-tier">
					{m.MANAGED_TIER_LABEL[grant.tier ?? "watch"]}
				</Badge>
				<span className="text-xs text-stone-500 dark:text-stone-400">
					{grant.revokedAt ? m.MANAGED_REVOKED_ON(day(grant.revokedAt)) : m.MANAGED_UNTIL(day(grant.expiresAt))}
				</span>
				{editable ? (
					<Button size="sm" variant="outline" className="ml-auto h-7 text-xs" onClick={revoke} disabled={busy}>
						{m.MANAGED_REVOKE}
					</Button>
				) : null}
			</div>
			<TierAndTargets grant={grant} editable={editable} busy={busy} onSave={change} />
			{grant.staff.length ? (
				<ul className="flex flex-col divide-y divide-stone-100 text-xs dark:divide-stone-800/60">
					{grant.staff.map((s) => (
						<li key={s.email} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
							<span className="font-medium text-stone-900 dark:text-stone-100">{s.name || s.email}</span>
							{s.name ? <span className="text-stone-500 dark:text-stone-400">{s.email}</span> : null}
							<Badge variant="outline" className="h-5 px-2 text-[11px]">
								{m.MANAGED_STAFF_STATUS[s.status]}
							</Badge>
							<span className="text-stone-500 dark:text-stone-400">
								{s.lastAccessAt ? m.MANAGED_LAST_ACCESS(day(s.lastAccessAt)) : m.MANAGED_NO_ACCESS_YET}
							</span>
							{editable ? (
								<Button
									size="sm"
									variant="ghost"
									className="ml-auto h-6 px-2 text-xs"
									disabled={busy}
									onClick={() => void change({ removeStaff: [s.email] }, m.MANAGED_STAFF_REMOVED)}
								>
									{m.MANAGED_REMOVE}
								</Button>
							) : null}
						</li>
					))}
				</ul>
			) : (
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_NO_STAFF}</p>
			)}
			{editable ? (
				<div className="flex flex-wrap items-end gap-2">
					<div className="flex flex-col gap-1">
						<Label htmlFor={`add-${grant.id}`} className="text-xs">{m.MANAGED_ADD_STAFF}</Label>
						<Input
							id={`add-${grant.id}`}
							type="email"
							value={addEmail}
							onChange={(e) => setAddEmail(e.target.value)}
							className="h-8 w-[220px] text-xs"
						/>
					</div>
					<Button
						size="sm"
						variant="outline"
						className="h-8 text-xs"
						disabled={busy || !addEmail.trim()}
						onClick={() => void change({ addStaff: [addEmail.trim()] }, m.MANAGED_STAFF_ADDED)}
					>
						{m.MANAGED_ADD}
					</Button>
					<div className="flex flex-col gap-1">
						<Label htmlFor={`expiry-${grant.id}`} className="text-xs">{m.MANAGED_CHANGE_EXPIRY}</Label>
						<Input
							id={`expiry-${grant.id}`}
							type="date"
							min={minDay}
							max={view.latestExpiry}
							value={expiresOn}
							onChange={(e) => setExpiresOn(e.target.value)}
							className="h-8 w-[160px] text-xs"
						/>
					</div>
					<Button
						size="sm"
						variant="outline"
						className="h-8 text-xs"
						disabled={busy || !expiresOn || expiresOn < minDay || expiresOn > view.latestExpiry}
						onClick={() => void change({ expiresOn }, m.MANAGED_EXPIRY_CHANGED)}
					>
						{m.MANAGED_SAVE_EXPIRY}
					</Button>
				</div>
			) : null}
		</li>
	);
}

export default function ManagedServiceSettings() {
	const m = getMessage();
	const [view, setView] = useState<View | null>(null);
	const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
	const [providerKey, setProviderKey] = useState("");
	const [staffText, setStaffText] = useState("");
	const [expiresOn, setExpiresOn] = useState("");
	const [saving, setSaving] = useState(false);
	const [tier, setTier] = useState<Tier>("watch");
	const [playbooksKey, setPlaybooksKey] = useState(0);
	const minDay = useMemo(() => tomorrow(), []);

	const load = useCallback(async () => {
		setState("loading");
		try {
			const response = await fetch("/api/managed/grants", { headers: getRequestHeaders({}) });
			const body = (await response.json().catch(() => null)) as { data?: View; err?: string } | null;
			if (!response.ok || !body?.data) throw new Error(body?.err || String(response.status));
			setView(body.data);
			setProviderKey((current) => current || body.data!.providers[0]?.key || "");
			setState("ready");
			setPlaybooksKey((k) => k + 1);
		} catch {
			setState("failed");
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	const provider = view?.providers.find((p) => p.key === providerKey);
	const staff = emailsIn(staffText);
	const invalidExpiry = !!expiresOn && (!view || expiresOn < minDay || expiresOn > view.latestExpiry);
	const hasActive = !!view?.grants.some((g) => g.providerKey === providerKey && g.status === "active");
	const canGrant = !!provider && staff.length > 0 && !!expiresOn && !invalidExpiry && !saving && !hasActive;

	const grant = async () => {
		setSaving(true);
		const result = await send("/api/managed/grants", "POST", { providerKey, expiresOn, staff, tier });
		setSaving(false);
		if (!result.ok) {
			toast.error(result.err || m.MANAGED_SAVE_FAILED, { id: "managed-grant" });
			return;
		}
		toast.success(m.MANAGED_GRANTED, { id: "managed-grant" });
		setStaffText("");
		setExpiresOn("");
		await load();
	};

	if (state === "loading" && !view) {
		return (
			<div className="flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
				<Loader2 className="h-3.5 w-3.5 animate-spin" />
				{m.MANAGED_LOADING}
			</div>
		);
	}
	if (state === "failed" && !view) {
		return (
			<div className="flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
				<span>{m.MANAGED_LOAD_FAILED}</span>
				<Button size="sm" variant="outline" className="h-7" onClick={() => void load()}>
					{m.CONTROLS_RETRY}
				</Button>
			</div>
		);
	}
	if (!view) return null;

	return (
		<div className="flex flex-col gap-6" data-testid="managed-service-settings">
			<section className="flex flex-col gap-3">
				<div>
					<h3 className="flex items-center gap-1.5 text-sm font-semibold text-stone-900 dark:text-stone-100">
						<ShieldCheck className="h-4 w-4" />
						{m.MANAGED_GRANT_TITLE}
					</h3>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_GRANT_DESCRIPTION(view.maxDays)}</p>
				</div>
				<ul className="list-disc pl-5 text-xs text-stone-600 dark:text-stone-300">
					<li>{m.MANAGED_SCOPE_READS}</li>
					<li>{m.MANAGED_SCOPE_WRITES}</li>
					<li>{m.MANAGED_SCOPE_NEVER}</li>
					<li>{m.MANAGED_SCOPE_AUDIT}</li>
				</ul>
				<div className="flex flex-wrap items-end gap-2">
					<div className="flex flex-col gap-1">
						<Label className="text-xs">{m.MANAGED_PROVIDER}</Label>
						<Select value={providerKey} onValueChange={setProviderKey} disabled={!view.providers.length}>
							<SelectTrigger className="h-8 w-[240px] text-xs" aria-label={m.MANAGED_PROVIDER}>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{view.providers.map((p) => (
									<SelectItem key={p.key} value={p.key} className="text-xs">
										{p.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
					<div className="flex flex-col gap-1">
						<Label className="text-xs">{m.MANAGED_TIER_FIELD}</Label>
						<Select value={tier} onValueChange={(v) => setTier(v as Tier)}>
							<SelectTrigger className="h-8 w-[160px] text-xs" aria-label={m.MANAGED_TIER_FIELD}>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{TIERS.map((t) => (
									<SelectItem key={t} value={t} className="text-xs">
										{m.MANAGED_TIER_LABEL[t]}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
					<div className="flex flex-col gap-1">
						<Label htmlFor="managed-expiry" className="text-xs">{m.MANAGED_EXPIRY}</Label>
						<Input
							id="managed-expiry"
							type="date"
							required
							min={minDay}
							max={view.latestExpiry}
							value={expiresOn}
							onChange={(e) => setExpiresOn(e.target.value)}
							className="h-8 w-[160px] text-xs"
						/>
					</div>
				</div>
				<div className="flex max-w-xl flex-col gap-1">
					<Label htmlFor="managed-staff" className="text-xs">{m.MANAGED_STAFF}</Label>
					<Textarea
						id="managed-staff"
						value={staffText}
						onChange={(e) => setStaffText(e.target.value)}
						placeholder={provider ? m.MANAGED_STAFF_PLACEHOLDER(provider.emailDomains[0] ?? "") : undefined}
						className="min-h-[64px] text-xs"
					/>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_STAFF_NOTE(view.maxStaff)}</p>
				</div>
				<p className="max-w-xl text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_TIER_DESCRIPTION[tier]}</p>
				{invalidExpiry ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.MANAGED_EXPIRY_REQUIRED(view.maxDays)}</p> : null}
				{hasActive ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_GRANT_EXISTS}</p> : null}
				<div>
					<Button size="sm" className="h-8" onClick={grant} disabled={!canGrant}>
						{saving ? m.MANAGED_GRANTING : m.MANAGED_GRANT_BUTTON}
					</Button>
				</div>
			</section>

			<section className="flex flex-col gap-3">
				<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.MANAGED_GRANTS_TITLE}</h3>
				{view.grants.length ? (
					<ul className="flex flex-col gap-3">
						{view.grants.map((g) => (
							<GrantCard key={g.id} grant={g} view={view} onChanged={load} />
						))}
					</ul>
				) : (
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_NO_GRANTS}</p>
				)}
			</section>

			<ManagedPlaybooks refreshKey={playbooksKey} />
			{/* SHIELD: managed relay — the outbound feed to the provider's operator console. */}
			<ManagedRelaySettings />
		</div>
	);
}
