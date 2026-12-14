"use client";

/**
 * SHIELD: customer portal SSO — the SSO tab of a portal customer (Settings →
 * Super admin → Portal customers). A platform administrator sets the
 * customer's identity provider (SAML or OIDC), claims and verifies its email
 * domains, and turns SSO on, enforced and just-in-time provisioning. It shows
 * what the customer's IT gives their provider: entity ID / metadata URL, ACS
 * URL, OIDC redirect URI, the domain TXT records, and a sign-in link to test
 * with. Presentation only: every route checks the platform administrator.
 * The OIDC client secret is write-only here: the API never returns it.
 */

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Failed, Field, Forbidden, Loading, SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import { issuerApi, IssuerApiError } from "@/components/(playground)/settings/super-admin/license-issuer";
import getMessage from "@/constants/messages";
import type { PortalSsoAdminView, PortalSsoProtocol } from "@/lib/portal/sso/types";

type Load = { state: "loading" } | { state: "forbidden"; message: string } | { state: "error"; message: string } | { state: "ready"; data: PortalSsoAdminView };

const errorOf = (error: unknown) => (error instanceof Error ? error.message : getMessage().PORTAL_LOAD_FAILED);

const PEM_BLOCK = new RegExp("-{5}BEGIN CERTIFICATE-{5}[\\s\\S]*?-{5}END CERTIFICATE-{5}", "g");

/** Pasted certificates: each PEM block, or the whole text as one base64 certificate. */
function certificatesFrom(text: string): string[] {
	const blocks = text.match(PEM_BLOCK);
	if (blocks?.length) return blocks;
	return text.trim() ? [text.trim()] : [];
}

function CopyField({ label, value }: { label: string; value: string }) {
	return (
		<Field label={label}>
			<Input readOnly value={value} aria-label={label} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
		</Field>
	);
}

function SettingsForm({ customerId, view, onSaved }: { customerId: string; view: PortalSsoAdminView; onSaved: (view: PortalSsoAdminView) => void }) {
	const m = getMessage();
	const [protocol, setProtocol] = useState<PortalSsoProtocol>(view.protocol);
	const [enabled, setEnabled] = useState(view.enabled);
	const [enforced, setEnforced] = useState(view.enforced);
	const [jit, setJit] = useState(view.jitProvisioning);
	const [breakGlass, setBreakGlass] = useState(view.breakGlassUserId || "");
	const [metadataUrl, setMetadataUrl] = useState("");
	const [metadataXml, setMetadataXml] = useState("");
	const [entityId, setEntityId] = useState(view.saml.idpEntityId || "");
	const [ssoUrl, setSsoUrl] = useState(view.saml.idpSsoUrl || "");
	const [certificates, setCertificates] = useState("");
	const [emailAttribute, setEmailAttribute] = useState(view.saml.emailAttribute);
	const [nameAttribute, setNameAttribute] = useState(view.saml.nameAttribute);
	const [issuer, setIssuer] = useState(view.oidc.issuer || "");
	const [clientId, setClientId] = useState(view.oidc.clientId || "");
	const [clientSecret, setClientSecret] = useState("");
	const [scopes, setScopes] = useState(view.oidc.scopes);
	const [busy, setBusy] = useState(false);

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		try {
			const saml: Record<string, unknown> = { emailAttribute, nameAttribute };
			if (metadataXml.trim()) saml.metadataXml = metadataXml;
			else if (metadataUrl.trim()) saml.metadataUrl = metadataUrl.trim();
			else {
				saml.idpEntityId = entityId;
				saml.idpSsoUrl = ssoUrl;
				if (certificates.trim()) saml.certificates = certificatesFrom(certificates);
			}
			const body = {
				protocol,
				enabled,
				enforced,
				jitProvisioning: jit,
				breakGlassUserId: breakGlass || null,
				...(protocol === "saml" ? { saml } : { oidc: { issuer, clientId, scopes, ...(clientSecret ? { clientSecret } : {}) } }),
			};
			const saved = await issuerApi<PortalSsoAdminView>(`/api/admin/portal/customers/${encodeURIComponent(customerId)}/sso`, { method: "PUT", body: JSON.stringify(body) });
			setClientSecret("");
			setCertificates("");
			setMetadataXml("");
			setMetadataUrl("");
			toast.success(m.PORTAL_SSO_SAVED);
			onSaved(saved);
		} catch (error) {
			toast.error(errorOf(error));
		} finally {
			setBusy(false);
		}
	};

	return (
		<form onSubmit={submit} className="flex flex-col gap-3" noValidate>
			<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
				<Field label={m.PORTAL_SSO_PROTOCOL}>
					<select className={SELECT_CLASSES} value={protocol} onChange={(e) => setProtocol(e.target.value as PortalSsoProtocol)} aria-label={m.PORTAL_SSO_PROTOCOL}>
						<option value="saml">{m.PORTAL_SSO_PROTOCOL_SAML}</option>
						<option value="oidc">{m.PORTAL_SSO_PROTOCOL_OIDC}</option>
					</select>
				</Field>
				<Field label={m.PORTAL_SSO_BREAK_GLASS} help={m.PORTAL_SSO_BREAK_GLASS_HELP}>
					<select className={SELECT_CLASSES} value={breakGlass} onChange={(e) => setBreakGlass(e.target.value)} aria-label={m.PORTAL_SSO_BREAK_GLASS}>
						<option value="">{m.PORTAL_SSO_BREAK_GLASS_NONE}</option>
						{view.owners.map((owner) => (
							<option key={owner.id} value={owner.id}>
								{owner.email}
							</option>
						))}
					</select>
				</Field>
			</div>
			{protocol === "saml" ? (
				<fieldset className="flex flex-col gap-3 rounded-md border border-stone-200 p-3 dark:border-stone-800">
					<legend className="px-1 text-xs font-medium text-stone-700 dark:text-stone-300">{m.PORTAL_SSO_PROTOCOL_SAML}</legend>
					<Field label={m.PORTAL_SSO_METADATA_URL} help={m.PORTAL_SSO_METADATA_HELP}>
						<Input value={metadataUrl} onChange={(e) => setMetadataUrl(e.target.value)} aria-label={m.PORTAL_SSO_METADATA_URL} placeholder={m.PORTAL_SSO_URL_PLACEHOLDER} />
					</Field>
					<Field label={m.PORTAL_SSO_METADATA_XML}>
						<Textarea rows={3} value={metadataXml} onChange={(e) => setMetadataXml(e.target.value)} aria-label={m.PORTAL_SSO_METADATA_XML} className="font-mono text-xs" />
					</Field>
					<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
						<Field label={m.PORTAL_SSO_IDP_ENTITY_ID}>
							<Input value={entityId} onChange={(e) => setEntityId(e.target.value)} aria-label={m.PORTAL_SSO_IDP_ENTITY_ID} />
						</Field>
						<Field label={m.PORTAL_SSO_IDP_SSO_URL}>
							<Input value={ssoUrl} onChange={(e) => setSsoUrl(e.target.value)} aria-label={m.PORTAL_SSO_IDP_SSO_URL} placeholder={m.PORTAL_SSO_URL_PLACEHOLDER} />
						</Field>
					</div>
					<Field label={m.PORTAL_SSO_CERTIFICATES} help={m.PORTAL_SSO_CERTIFICATES_HELP(view.saml.certificateCount)}>
						<Textarea rows={3} value={certificates} onChange={(e) => setCertificates(e.target.value)} aria-label={m.PORTAL_SSO_CERTIFICATES} className="font-mono text-xs" />
					</Field>
					{view.saml.certificateFingerprints.length ? (
						<ul className="flex flex-col gap-0.5 text-xs text-stone-500 dark:text-stone-400">
							{view.saml.certificateFingerprints.map((fingerprint) => (
								<li key={fingerprint} className="break-all font-mono">
									{m.PORTAL_SSO_FINGERPRINT(fingerprint)}
								</li>
							))}
						</ul>
					) : null}
					<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
						<Field label={m.PORTAL_SSO_EMAIL_ATTRIBUTE}>
							<Input value={emailAttribute} onChange={(e) => setEmailAttribute(e.target.value)} aria-label={m.PORTAL_SSO_EMAIL_ATTRIBUTE} />
						</Field>
						<Field label={m.PORTAL_SSO_NAME_ATTRIBUTE}>
							<Input value={nameAttribute} onChange={(e) => setNameAttribute(e.target.value)} aria-label={m.PORTAL_SSO_NAME_ATTRIBUTE} />
						</Field>
					</div>
				</fieldset>
			) : (
				<fieldset className="grid grid-cols-1 gap-3 rounded-md border border-stone-200 p-3 md:grid-cols-2 dark:border-stone-800">
					<legend className="px-1 text-xs font-medium text-stone-700 dark:text-stone-300">{m.PORTAL_SSO_PROTOCOL_OIDC}</legend>
					<Field label={m.PORTAL_SSO_OIDC_ISSUER}>
						<Input value={issuer} onChange={(e) => setIssuer(e.target.value)} aria-label={m.PORTAL_SSO_OIDC_ISSUER} placeholder={m.PORTAL_SSO_URL_PLACEHOLDER} />
					</Field>
					<Field label={m.PORTAL_SSO_OIDC_CLIENT_ID}>
						<Input value={clientId} onChange={(e) => setClientId(e.target.value)} aria-label={m.PORTAL_SSO_OIDC_CLIENT_ID} />
					</Field>
					<Field label={m.PORTAL_SSO_OIDC_CLIENT_SECRET} help={view.oidc.clientSecretSet ? m.PORTAL_SSO_OIDC_SECRET_SET : m.PORTAL_SSO_OIDC_SECRET_UNSET}>
						<Input type="password" autoComplete="new-password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} aria-label={m.PORTAL_SSO_OIDC_CLIENT_SECRET} />
					</Field>
					<Field label={m.PORTAL_SSO_OIDC_SCOPES}>
						<Input value={scopes} onChange={(e) => setScopes(e.target.value)} aria-label={m.PORTAL_SSO_OIDC_SCOPES} />
					</Field>
				</fieldset>
			)}
			<div className="flex flex-col gap-2 text-sm">
				<label className="flex items-center gap-2">
					<input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
					{m.PORTAL_SSO_ENABLED}
				</label>
				<label className="flex items-center gap-2">
					<input type="checkbox" checked={enforced} onChange={(e) => setEnforced(e.target.checked)} />
					{m.PORTAL_SSO_ENFORCED}
				</label>
				<label className="flex items-center gap-2">
					<input type="checkbox" checked={jit} onChange={(e) => setJit(e.target.checked)} />
					{m.PORTAL_SSO_JIT}
				</label>
			</div>
			<div>
				<Button type="submit" disabled={busy}>
					{busy ? m.PORTAL_WORKING : m.PORTAL_ADMIN_SAVE}
				</Button>
			</div>
		</form>
	);
}

function Domains({ customerId, view, onChanged }: { customerId: string; view: PortalSsoAdminView; onChanged: () => void }) {
	const m = getMessage();
	const [domain, setDomain] = useState("");
	const [busy, setBusy] = useState(false);
	const base = `/api/admin/portal/customers/${encodeURIComponent(customerId)}/sso/domains`;
	const run = async (action: () => Promise<unknown>, success?: string) => {
		setBusy(true);
		try {
			await action();
			if (success) toast.success(success);
			onChanged();
		} catch (error) {
			toast.error(errorOf(error));
		} finally {
			setBusy(false);
		}
	};
	const add = (event: FormEvent) => {
		event.preventDefault();
		run(async () => {
			await issuerApi(base, { method: "POST", body: JSON.stringify({ domain }) });
			setDomain("");
		});
	};
	return (
		<div className="flex flex-col gap-3">
			<form onSubmit={add} className="flex flex-wrap items-end gap-2" noValidate>
				<Field label={m.PORTAL_SSO_DOMAIN_LABEL}>
					<Input value={domain} onChange={(e) => setDomain(e.target.value.toLowerCase())} aria-label={m.PORTAL_SSO_DOMAIN_LABEL} placeholder={m.PORTAL_SSO_DOMAIN_PLACEHOLDER} />
				</Field>
				<Button type="submit" variant="outline" disabled={busy || !domain.trim()}>
					{m.PORTAL_SSO_DOMAIN_ADD}
				</Button>
			</form>
			{!view.domains.length ? (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.PORTAL_SSO_DOMAINS_EMPTY}</p>
			) : (
				<ul className="divide-y divide-stone-100 text-sm dark:divide-stone-800">
					{view.domains.map((entry) => (
						<li key={entry.id} className="flex flex-col gap-2 py-2">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<span className="font-mono text-xs">
									{entry.domain} · {entry.verified ? m.PORTAL_SSO_DOMAIN_VERIFIED : m.PORTAL_SSO_DOMAIN_PENDING}
								</span>
								<div className="flex gap-2">
									{!entry.verified ? (
										<Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => issuerApi(`${base}/${encodeURIComponent(entry.id)}/verify`, { method: "POST" }), m.PORTAL_SSO_DOMAIN_VERIFIED_TOAST)}>
											{m.PORTAL_SSO_DOMAIN_VERIFY}
										</Button>
									) : null}
									<Button
										size="sm"
										variant="ghost"
										disabled={busy}
										onClick={() => {
											if (window.confirm(m.PORTAL_SSO_DOMAIN_REMOVE_CONFIRM(entry.domain))) run(() => issuerApi(`${base}/${encodeURIComponent(entry.id)}`, { method: "DELETE" }));
										}}
									>
										{m.PORTAL_SSO_DOMAIN_REMOVE}
									</Button>
								</div>
							</div>
							{!entry.verified ? (
								<div className="grid grid-cols-1 gap-2 md:grid-cols-2">
									<CopyField label={m.PORTAL_SSO_TXT_NAME} value={entry.txtName} />
									<CopyField label={m.PORTAL_SSO_TXT_VALUE} value={entry.txtValue} />
								</div>
							) : null}
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

export default function PortalCustomerSso({ customerId }: { customerId: string }) {
	const m = getMessage();
	const [load, setLoad] = useState<Load>({ state: "loading" });
	const reload = useCallback(() => {
		setLoad({ state: "loading" });
		issuerApi<PortalSsoAdminView>(`/api/admin/portal/customers/${encodeURIComponent(customerId)}/sso`)
			.then((data) => setLoad({ state: "ready", data }))
			.catch((error: unknown) => {
				const message = errorOf(error);
				setLoad(error instanceof IssuerApiError && error.status === 403 ? { state: "forbidden", message } : { state: "error", message });
			});
	}, [customerId]);
	useEffect(() => {
		reload();
	}, [reload]);

	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
	const view = load.data;
	const section = "rounded-lg border border-stone-200 p-4 dark:border-stone-800";
	const heading = "mb-3 text-sm font-semibold text-stone-900 dark:text-stone-100";
	return (
		<div className="flex flex-col gap-4">
			<div className={section}>
				<h3 className={heading}>{m.PORTAL_SSO_PROVIDER_DETAILS}</h3>
				{view.urls ? (
					<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
						<CopyField label={m.PORTAL_SSO_SP_ENTITY_ID} value={view.urls.entityId} />
						<CopyField label={m.PORTAL_SSO_SP_ACS_URL} value={view.urls.acsUrl} />
						<CopyField label={m.PORTAL_SSO_SP_METADATA_URL} value={view.urls.metadataUrl} />
						<CopyField label={m.PORTAL_SSO_OIDC_REDIRECT_URI} value={view.urls.oidcCallbackUrl} />
						<CopyField label={m.PORTAL_SSO_TEST_LINK} value={view.urls.loginUrl} />
					</div>
				) : (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.PORTAL_SSO_NO_PORTAL_HOST}</p>
				)}
				<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{view.complete ? (view.enabled ? m.PORTAL_SSO_STATE_LIVE : m.PORTAL_SSO_STATE_READY) : m.PORTAL_SSO_STATE_INCOMPLETE}</p>
			</div>
			<div className={section}>
				<h3 className={heading}>{m.PORTAL_SSO_SETTINGS}</h3>
				<SettingsForm key={view.updatedAt || "new"} customerId={customerId} view={view} onSaved={(data) => setLoad({ state: "ready", data })} />
			</div>
			<div className={section}>
				<h3 className={heading}>{m.PORTAL_SSO_DOMAINS}</h3>
				<p className="mb-3 text-xs text-stone-500 dark:text-stone-400">{m.PORTAL_SSO_DOMAINS_HELP}</p>
				<Domains customerId={customerId} view={view} onChanged={reload} />
			</div>
		</div>
	);
}
