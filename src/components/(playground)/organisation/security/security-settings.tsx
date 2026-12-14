"use client";

/**
 * SHIELD: Organisation → Security. SAML single sign-on, verified domains,
 * enforced SSO with a break-glass account, the group-to-role mapping SAML and
 * SCIM share, and SCIM tokens. Presentation only: every change is checked on
 * the server (api/organisation/sso, api/organisation/scim).
 */

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Copy, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import type { SsoView } from "@/lib/sso/admin";
import type { RoleMapping } from "@/lib/sso/settings";

type Draft = {
	samlEnabled: boolean;
	idpMetadataUrl: string;
	idpMetadataXml: string;
	emailAttribute: string;
	nameAttribute: string;
	groupsAttribute: string;
	roleMap: RoleMapping[];
	syncRolesOnLogin: boolean;
	allowIdpInitiated: boolean;
	enforceSso: boolean;
	breakGlassUserId: string;
};

type RoleOption = { key: string; name: string };

const SECTION = "flex flex-col gap-4 rounded-md border border-stone-200 p-4 dark:border-stone-800";
const HEADING = "text-sm font-semibold text-stone-800 dark:text-stone-100";
const HINT = "text-xs text-stone-500 dark:text-stone-400";
const MONO = "break-all font-mono text-xs text-stone-700 dark:text-stone-300";

const toDraft = (view: SsoView): Draft => ({
	samlEnabled: view.settings.samlEnabled,
	idpMetadataUrl: view.settings.idpMetadataUrl || "",
	idpMetadataXml: "",
	emailAttribute: view.settings.emailAttribute,
	nameAttribute: view.settings.nameAttribute,
	groupsAttribute: view.settings.groupsAttribute,
	roleMap: view.settings.roleMap,
	syncRolesOnLogin: view.settings.syncRolesOnLogin,
	allowIdpInitiated: view.settings.allowIdpInitiated,
	enforceSso: view.settings.enforceSso,
	breakGlassUserId: view.settings.breakGlassUserId || "",
});

async function send(url: string, method: string, body?: unknown): Promise<{ ok: boolean; data?: any; err?: string }> {
	try {
		const res = await fetch(url, {
			method,
			headers: body === undefined ? undefined : { "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const json = await res.json().catch(() => ({}));
		return { ok: res.ok, data: json?.data, err: json?.err };
	} catch {
		return { ok: false };
	}
}

function CopyRow({ label, value }: { label: string; value: string }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-1">
			<span className={HINT}>{label}</span>
			<div className="flex items-start gap-2">
				<code className={`${MONO} flex-1 rounded-sm bg-stone-50 px-2 py-1 dark:bg-stone-900`}>{value || "—"}</code>
				<Button
					type="button"
					size="sm"
					variant="outline"
					aria-label={m.SSO_COPY(label)}
					disabled={!value}
					onClick={() => navigator.clipboard?.writeText(value).then(() => toast.success(m.SSO_COPIED), () => undefined)}
				>
					<Copy className="h-3 w-3" />
				</Button>
			</div>
		</div>
	);
}

function Toggle({ id, label, hint, checked, disabled, onChange }: { id: string; label: string; hint: string; checked: boolean; disabled: boolean; onChange: (v: boolean) => void }) {
	return (
		<div className="flex items-start justify-between gap-4">
			<div className="flex flex-col gap-1">
				<Label htmlFor={id}>{label}</Label>
				<p className={HINT}>{hint}</p>
			</div>
			<Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
		</div>
	);
}

export default function SecuritySettings() {
	const m = getMessage();
	const [view, setView] = useState<SsoView | null>(null);
	const [draft, setDraft] = useState<Draft | null>(null);
	const [roles, setRoles] = useState<RoleOption[]>([]);
	const [failed, setFailed] = useState(false);
	const [saving, setSaving] = useState(false);
	const [newDomain, setNewDomain] = useState("");
	const [busy, setBusy] = useState<string | null>(null);
	const [freshToken, setFreshToken] = useState<string | null>(null);

	const load = useCallback(async () => {
		setFailed(false);
		const res = await send("/api/organisation/sso", "GET");
		if (!res.ok || !res.data) {
			setFailed(true);
			return;
		}
		setView(res.data);
		setDraft(toDraft(res.data));
		if (res.data.canEdit) {
			const r = await send("/api/organisation/roles", "GET");
			if (r.ok && Array.isArray(r.data?.roles)) setRoles(r.data.roles.map((role: RoleOption) => ({ key: role.key, name: role.name })));
		}
	}, []);

	useEffect(() => {
		load();
	}, [load]);

	if (failed) {
		return (
			<div role="alert" className="flex items-center gap-3 rounded-md border border-red-200 p-4 text-sm text-red-700 dark:border-red-900 dark:text-red-300">
				{m.SSO_LOAD_FAILED}
				<Button size="sm" variant="outline" onClick={load}>
					{m.SSO_RETRY}
				</Button>
			</div>
		);
	}
	if (!view || !draft) return <p className={`${HINT} text-sm`}>{m.SSO_LOADING}</p>;

	const disabled = !view.canEdit || saving;
	const sp = view.serviceProvider;
	const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });

	const save = async () => {
		setSaving(true);
		const res = await send("/api/organisation/sso", "PUT", {
			...draft,
			idpMetadataUrl: draft.idpMetadataUrl.trim() || null,
			idpMetadataXml: draft.idpMetadataXml.trim() || undefined,
			breakGlassUserId: draft.breakGlassUserId || null,
			roleMap: draft.roleMap.filter((r) => r.group.trim() && r.role.trim()),
		});
		setSaving(false);
		if (!res.ok) {
			toast.error(res.err || m.SSO_SAVE_FAILED);
			return;
		}
		toast.success(m.SSO_SAVED);
		await load();
	};

	const addDomain = async () => {
		if (!newDomain.trim()) return;
		setBusy("domain-add");
		const res = await send("/api/organisation/sso/domains", "POST", { domain: newDomain.trim() });
		setBusy(null);
		if (!res.ok) {
			toast.error(res.err || m.SSO_SAVE_FAILED);
			return;
		}
		setNewDomain("");
		await load();
	};

	const domainAction = async (id: string, action: "verify" | "remove") => {
		setBusy(`${action}-${id}`);
		const res = await send(`/api/organisation/sso/domains/${encodeURIComponent(id)}${action === "verify" ? "/verify" : ""}`, action === "verify" ? "POST" : "DELETE");
		setBusy(null);
		if (!res.ok) {
			toast.error(res.err || m.SSO_SAVE_FAILED);
			return;
		}
		if (action === "verify") toast.success(m.SSO_DOMAIN_VERIFIED);
		await load();
	};

	const newToken = async () => {
		setBusy("token");
		const res = await send("/api/organisation/scim/tokens", "POST");
		setBusy(null);
		if (!res.ok || !res.data?.token) {
			toast.error(res.err || m.SSO_SAVE_FAILED);
			return;
		}
		setFreshToken(res.data.token);
		await load();
	};

	const revokeToken = async (id: string) => {
		setBusy(`revoke-${id}`);
		const res = await send(`/api/organisation/scim/tokens/${encodeURIComponent(id)}`, "DELETE");
		setBusy(null);
		if (!res.ok) {
			toast.error(res.err || m.SSO_SAVE_FAILED);
			return;
		}
		await load();
	};

	const liveTokens = view.scim.tokens.filter((t) => !t.revokedAt);
	const ownerId = view.ownerUserId;

	return (
		<div className="flex max-w-3xl flex-col gap-6">
			{!view.canEdit && (
				<p className="rounded-md border border-stone-200 bg-stone-50 p-3 text-xs text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300">
					{m.SSO_READ_ONLY}
				</p>
			)}

			<section className={SECTION}>
				<div className="flex flex-col gap-1">
					<h2 className={HEADING}>{m.SSO_SP_TITLE}</h2>
					<p className={HINT}>{m.SSO_SP_HINT}</p>
				</div>
				<CopyRow label={m.SSO_SP_ENTITY_ID} value={sp.entityId} />
				<CopyRow label={m.SSO_SP_ACS_URL} value={sp.acsUrl} />
				<CopyRow label={m.SSO_SP_METADATA_URL} value={sp.metadataUrl} />
				<CopyRow label={m.SSO_SP_LOGIN_URL} value={sp.loginUrl} />
			</section>

			<section className={SECTION}>
				<h2 className={HEADING}>{m.SSO_SAML_TITLE}</h2>
				<Toggle id="sso-saml-enabled" label={m.SSO_SAML_ENABLED} hint={m.SSO_SAML_ENABLED_HINT} checked={draft.samlEnabled} disabled={disabled} onChange={(v) => set({ samlEnabled: v, enforceSso: v ? draft.enforceSso : false })} />
				<div className="flex flex-col gap-1">
					<Label htmlFor="sso-metadata-url">{m.SSO_METADATA_URL}</Label>
					<p className={HINT}>{m.SSO_METADATA_URL_HINT}</p>
					<Input id="sso-metadata-url" value={draft.idpMetadataUrl} disabled={disabled} placeholder={m.SSO_METADATA_URL_PLACEHOLDER} onChange={(e) => set({ idpMetadataUrl: e.target.value })} />
				</div>
				<div className="flex flex-col gap-1">
					<Label htmlFor="sso-metadata-xml">{m.SSO_METADATA_XML}</Label>
					<p className={HINT}>{m.SSO_METADATA_XML_HINT}</p>
					<Textarea id="sso-metadata-xml" rows={4} value={draft.idpMetadataXml} disabled={disabled} className="font-mono text-xs" onChange={(e) => set({ idpMetadataXml: e.target.value })} />
				</div>
				<div className="rounded-sm bg-stone-50 p-3 text-xs dark:bg-stone-900">
					{view.settings.idpEntityId ? (
						<dl className="grid gap-1">
							<div><dt className={HINT}>{m.SSO_IDP_ENTITY_ID}</dt><dd className={MONO}>{view.settings.idpEntityId}</dd></div>
							<div><dt className={HINT}>{m.SSO_IDP_SSO_URL}</dt><dd className={MONO}>{view.settings.idpSsoUrl}</dd></div>
							<div><dt className={HINT}>{m.SSO_IDP_CERTIFICATES}</dt><dd className={MONO}>{view.settings.idpCertificateCount}</dd></div>
							{view.settings.metadataReadAt && <div><dt className={HINT}>{m.SSO_IDP_READ_AT}</dt><dd className={MONO}>{new Date(view.settings.metadataReadAt).toLocaleString()}</dd></div>}
						</dl>
					) : (
						<p className={HINT}>{m.SSO_IDP_NONE}</p>
					)}
				</div>
				<div className="grid gap-3 sm:grid-cols-3">
					{(["emailAttribute", "nameAttribute", "groupsAttribute"] as const).map((key) => (
						<div key={key} className="flex flex-col gap-1">
							<Label htmlFor={`sso-${key}`}>{m.SSO_ATTRIBUTE_LABEL(key)}</Label>
							<Input id={`sso-${key}`} value={draft[key]} disabled={disabled} className="font-mono text-xs" onChange={(e) => set({ [key]: e.target.value } as Partial<Draft>)} />
						</div>
					))}
				</div>
				<p className={HINT}>{m.SSO_ATTRIBUTE_HINT}</p>
				<Toggle id="sso-idp-initiated" label={m.SSO_IDP_INITIATED} hint={m.SSO_IDP_INITIATED_HINT} checked={draft.allowIdpInitiated} disabled={disabled} onChange={(v) => set({ allowIdpInitiated: v })} />
			</section>

			<section className={SECTION}>
				<div className="flex flex-col gap-1">
					<h2 className={HEADING}>{m.SSO_DOMAINS_TITLE}</h2>
					<p className={HINT}>{m.SSO_DOMAINS_HINT}</p>
				</div>
				{view.domains.length === 0 ? (
					<p className={HINT}>{m.SSO_DOMAINS_EMPTY}</p>
				) : (
					<ul className="flex flex-col gap-3">
						{view.domains.map((d) => (
							<li key={d.id} className="flex flex-col gap-2 rounded-sm border border-stone-200 p-3 dark:border-stone-800">
								<div className="flex items-center justify-between gap-2">
									<span className="font-mono text-sm">{d.domain}</span>
									<span className={d.verified ? "text-xs text-emerald-700 dark:text-emerald-400" : "text-xs text-amber-700 dark:text-amber-300"}>
										{d.verified ? m.SSO_DOMAIN_STATUS_VERIFIED : m.SSO_DOMAIN_STATUS_PENDING}
									</span>
								</div>
								{!d.verified && <CopyRow label={m.SSO_DOMAIN_TXT(d.txtName)} value={d.txtValue} />}
								<div className="flex gap-2">
									{!d.verified && (
										<Button size="sm" variant="outline" disabled={disabled || busy !== null} onClick={() => domainAction(d.id, "verify")}>
											{busy === `verify-${d.id}` ? m.SSO_WORKING : m.SSO_DOMAIN_VERIFY}
										</Button>
									)}
									<Button size="sm" variant="outline" disabled={disabled || busy !== null} onClick={() => domainAction(d.id, "remove")} aria-label={m.SSO_DOMAIN_REMOVE(d.domain)}>
										<Trash2 className="h-3 w-3" />
									</Button>
								</div>
							</li>
						))}
					</ul>
				)}
				<div className="flex gap-2">
					<Input aria-label={m.SSO_DOMAIN_ADD_LABEL} value={newDomain} disabled={!view.canEdit || busy !== null} placeholder="example.com" onChange={(e) => setNewDomain(e.target.value)} />
					<Button variant="outline" disabled={!view.canEdit || busy !== null || !newDomain.trim()} onClick={addDomain}>
						{busy === "domain-add" ? m.SSO_WORKING : m.SSO_DOMAIN_ADD}
					</Button>
				</div>
			</section>

			<section className={SECTION}>
				<div className="flex flex-col gap-1">
					<h2 className={HEADING}>{m.SSO_ROLE_MAP_TITLE}</h2>
					<p className={HINT}>{m.SSO_ROLE_MAP_HINT}</p>
				</div>
				{draft.roleMap.length === 0 && <p className={HINT}>{m.SSO_ROLE_MAP_EMPTY}</p>}
				{draft.roleMap.map((row, i) => (
					<div key={i} className="flex items-center gap-2">
						<Input aria-label={m.SSO_ROLE_MAP_GROUP} value={row.group} disabled={disabled} placeholder={m.SSO_ROLE_MAP_GROUP} onChange={(e) => set({ roleMap: draft.roleMap.map((r, j) => (j === i ? { ...r, group: e.target.value } : r)) })} />
						{roles.length ? (
							<select
								aria-label={m.SSO_ROLE_MAP_ROLE}
								value={row.role}
								disabled={disabled}
								onChange={(e) => set({ roleMap: draft.roleMap.map((r, j) => (j === i ? { ...r, role: e.target.value } : r)) })}
								className="h-9 rounded-md border border-stone-200 bg-transparent px-2 text-sm dark:border-stone-800"
							>
								<option value="">{m.SSO_ROLE_MAP_CHOOSE}</option>
								{roles.map((r) => (
									<option key={r.key} value={r.key}>{r.name}</option>
								))}
							</select>
						) : (
							<Input aria-label={m.SSO_ROLE_MAP_ROLE} value={row.role} disabled={disabled} placeholder={m.SSO_ROLE_MAP_ROLE} onChange={(e) => set({ roleMap: draft.roleMap.map((r, j) => (j === i ? { ...r, role: e.target.value } : r)) })} />
						)}
						<Button size="sm" variant="outline" disabled={disabled} aria-label={m.SSO_ROLE_MAP_REMOVE} onClick={() => set({ roleMap: draft.roleMap.filter((_, j) => j !== i) })}>
							<Trash2 className="h-3 w-3" />
						</Button>
					</div>
				))}
				<div>
					<Button size="sm" variant="outline" disabled={disabled || draft.roleMap.length >= 100} onClick={() => set({ roleMap: [...draft.roleMap, { group: "", role: "" }] })}>
						<Plus className="mr-1 h-3 w-3" />
						{m.SSO_ROLE_MAP_ADD}
					</Button>
				</div>
				<Toggle id="sso-sync-roles" label={m.SSO_SYNC_ROLES} hint={m.SSO_SYNC_ROLES_HINT} checked={draft.syncRolesOnLogin} disabled={disabled} onChange={(v) => set({ syncRolesOnLogin: v })} />
			</section>

			<section className={SECTION}>
				<h2 className={HEADING}>{m.SSO_ENFORCE_TITLE}</h2>
				<Toggle id="sso-enforce" label={m.SSO_ENFORCE} hint={m.SSO_ENFORCE_HINT} checked={draft.enforceSso} disabled={disabled || !draft.samlEnabled} onChange={(v) => set({ enforceSso: v })} />
				<div className="flex flex-col gap-1">
					<Label htmlFor="sso-break-glass">{m.SSO_BREAK_GLASS}</Label>
					<p className={HINT}>{m.SSO_BREAK_GLASS_HINT}</p>
					<select
						id="sso-break-glass"
						value={draft.breakGlassUserId}
						disabled={disabled}
						onChange={(e) => set({ breakGlassUserId: e.target.value })}
						className="h-9 rounded-md border border-stone-200 bg-transparent px-2 text-sm dark:border-stone-800"
					>
						<option value="">{m.SSO_BREAK_GLASS_OWNER}</option>
						{view.members.filter((mm) => mm.userId !== ownerId).map((mm) => (
							<option key={mm.userId} value={mm.userId}>{mm.name ? `${mm.name} (${mm.email})` : mm.email}</option>
						))}
					</select>
				</div>
				{draft.enforceSso && <p className="text-xs text-amber-700 dark:text-amber-300">{m.SSO_ENFORCE_WARNING}</p>}
			</section>

			<div>
				<Button onClick={save} disabled={disabled}>
					{saving ? m.SSO_SAVING : m.SSO_SAVE}
				</Button>
			</div>

			<section className={SECTION}>
				<div className="flex flex-col gap-1">
					<h2 className={HEADING}>{m.SCIM_TITLE}</h2>
					<p className={HINT}>{m.SCIM_HINT}</p>
				</div>
				<CopyRow label={m.SCIM_BASE_URL} value={sp.scimBaseUrl} />
				<p className={HINT}>{m.SCIM_COUNTS(view.scim.users, view.scim.groups)}</p>
				{freshToken && (
					<div role="status" className="flex flex-col gap-2 rounded-sm border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30">
						<p className="text-xs text-amber-800 dark:text-amber-200">{m.SCIM_TOKEN_SHOWN_ONCE}</p>
						<CopyRow label={m.SCIM_TOKEN} value={freshToken} />
						<div>
							<Button size="sm" variant="outline" onClick={() => setFreshToken(null)}>{m.SCIM_TOKEN_DONE}</Button>
						</div>
					</div>
				)}
				{view.scim.tokens.length === 0 ? (
					<p className={HINT}>{m.SCIM_TOKENS_EMPTY}</p>
				) : (
					<ul className="flex flex-col gap-2">
						{view.scim.tokens.map((t) => (
							<li key={t.id} className="flex items-center justify-between gap-2 rounded-sm border border-stone-200 p-2 text-xs dark:border-stone-800">
								<span className="font-mono">…{t.hint}</span>
								<span className={HINT}>
									{t.revokedAt
										? m.SCIM_TOKEN_REVOKED_AT(new Date(t.revokedAt).toLocaleDateString())
										: m.SCIM_TOKEN_LAST_USED(t.lastUsedAt ? new Date(t.lastUsedAt).toLocaleString() : null)}
								</span>
								{!t.revokedAt && (
									<Button size="sm" variant="outline" disabled={!view.canEdit || busy !== null} onClick={() => revokeToken(t.id)}>
										{busy === `revoke-${t.id}` ? m.SSO_WORKING : m.SCIM_TOKEN_REVOKE}
									</Button>
								)}
							</li>
						))}
					</ul>
				)}
				<div>
					<Button variant="outline" disabled={!view.canEdit || busy !== null} onClick={newToken}>
						{busy === "token" ? m.SSO_WORKING : liveTokens.length ? m.SCIM_TOKEN_ROTATE : m.SCIM_TOKEN_CREATE}
					</Button>
				</div>
			</section>
		</div>
	);
}
