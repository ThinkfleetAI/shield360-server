"use client";

/**
 * SHIELD: email connectors — Settings → Email safety → Mail connectors.
 * Connect Microsoft 365 or Google Workspace, see each connector's status and
 * health in plain sentences, pick its mode, check it now or disconnect it.
 * The exact permissions asked for are listed before anything is granted.
 * Presentation only: the routes authorize (collector.manage), validate and
 * seal credentials; secrets typed here are sent once and never shown again.
 */

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import getMessage from "@/constants/messages";
import { EMAIL_CONNECTORS_API, EMAIL_CONNECTOR_MODES, modeNeedsWrite, type EmailConnectorMode, type EmailConnectorProvider, type EmailConnectorView, type EmailConnectorsOverview } from "@/lib/security/email-safety/connectors/types";
import { sendJson, useJson } from "../../security/automation/api";

const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const INPUT = "w-full rounded-md border border-stone-200 bg-transparent px-3 py-1.5 text-sm dark:border-stone-800";
const PILL: Record<string, string> = {
	connected: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
	needs_attention: "bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
	pending: "bg-stone-100 text-stone-700 dark:bg-stone-900 dark:text-stone-300",
	disconnected: "bg-stone-100 text-stone-500 dark:bg-stone-900 dark:text-stone-400",
};
const PROVIDERS: EmailConnectorProvider[] = ["microsoft", "google"];

/** Where the browser goes for Microsoft's consent page (replaceable in tests, where jsdom cannot navigate). */
export const navigation = { to: (url: string) => window.location.assign(url) };

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : null);

function ModeSelect({ id, value, disabled, onChange, quarantineAllowed }: { id: string; value: EmailConnectorMode; disabled: boolean; onChange: (m: EmailConnectorMode) => void; quarantineAllowed: boolean }) {
	const m = getMessage();
	return (
		<div className="space-y-1">
			<Label htmlFor={id} className="text-xs font-medium">
				{m.ECN_MODE_LABEL}
			</Label>
			<select id={id} className={INPUT} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as EmailConnectorMode)}>
				{EMAIL_CONNECTOR_MODES.map((mode) => (
					<option key={mode} value={mode} disabled={mode === "quarantine" && !quarantineAllowed}>
						{m.ECN_MODES[mode].label}
					</option>
				))}
			</select>
			<p className={MUTED}>{m.ECN_MODES[value].hint}</p>
			{!quarantineAllowed ? <p className={MUTED}>{m.ECN_REFUSED.quarantine_not_allowed}</p> : null}
		</div>
	);
}

function Permissions({ provider, offer }: { provider: EmailConnectorProvider; offer: EmailConnectorsOverview }) {
	const m = getMessage();
	if (provider === "microsoft") {
		const row = (list: EmailConnectorsOverview["microsoft"]["readPermissions"]) => (
			<ul className="ml-4 list-disc space-y-0.5">
				{list.map((p) => (
					<li key={p.name} className="text-xs">
						<code className="font-mono">{p.name}</code> ({p.type}) — {m.ECN_PERMISSION_WHY[p.why]}
					</li>
				))}
			</ul>
		);
		return (
			<div className="space-y-1.5 rounded-md bg-stone-50 p-3 dark:bg-stone-900">
				<p className="text-xs font-medium">{m.ECN_PERMISSIONS}</p>
				<p className={MUTED}>{m.ECN_PERMISSIONS_READ}</p>
				{row(offer.microsoft.readPermissions)}
				<p className={MUTED}>{m.ECN_PERMISSIONS_WRITE}</p>
				{row(offer.microsoft.writePermissions)}
			</div>
		);
	}
	return (
		<div className="space-y-1.5 rounded-md bg-stone-50 p-3 dark:bg-stone-900">
			<p className="text-xs font-medium">{m.ECN_PERMISSIONS}</p>
			<p className={MUTED}>{m.ECN_GOOGLE_STEPS(offer.google.clientId)}</p>
			<p className={MUTED}>{m.ECN_PERMISSIONS_READ}</p>
			<code className="block break-all font-mono text-xs">{offer.google.readScopes.join(",")}</code>
			<p className={MUTED}>{m.ECN_PERMISSIONS_WRITE}</p>
			<code className="block break-all font-mono text-xs">{offer.google.writeScopes.join(",")}</code>
		</div>
	);
}

function ConnectForm({ provider, offer, onDone, onCancel }: { provider: EmailConnectorProvider; offer: EmailConnectorsOverview; onDone: () => void; onCancel: () => void }) {
	const m = getMessage();
	const shared = provider === "microsoft" ? offer.available.microsoftShared : offer.available.googleShared;
	const [own, setOwn] = useState(!shared);
	const [mode, setMode] = useState<EmailConnectorMode>("monitor");
	const [f, setF] = useState({ tenantId: "", clientId: "", clientSecret: "", domain: "", adminEmail: "", serviceAccountKey: "" });
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);
	const field = (key: keyof typeof f, label: string, type = "text") => (
		<div className="space-y-1">
			<Label htmlFor={`ecn-${provider}-${key}`} className="text-xs">
				{label}
			</Label>
			<input id={`ecn-${provider}-${key}`} type={type} autoComplete="off" spellCheck={false} className={INPUT} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} />
		</div>
	);
	const submit = async () => {
		setBusy(true);
		setProblem(null);
		const body =
			provider === "microsoft"
				? { provider, mode, ...(own ? { own: { tenantId: f.tenantId, clientId: f.clientId, clientSecret: f.clientSecret } } : {}) }
				: { provider, mode, domain: f.domain, adminEmail: f.adminEmail, ...(f.serviceAccountKey.trim() ? { serviceAccountKey: f.serviceAccountKey } : {}) };
		const res = await sendJson<{ consentUrl: string | null }>("POST", EMAIL_CONNECTORS_API, body);
		setBusy(false);
		if (!res.ok) return setProblem(res.err);
		setF({ ...f, clientSecret: "", serviceAccountKey: "" });
		if (res.body.consentUrl) {
			navigation.to(res.body.consentUrl);
			return;
		}
		toast.success(m.ECN_SAVED);
		onDone();
	};
	return (
		<div className="space-y-3 border-t border-stone-200 pt-3 dark:border-stone-800">
			<Permissions provider={provider} offer={offer} />
			{provider === "microsoft" ? (
				<>
					<p className={MUTED}>{m.ECN_MS_STEPS}</p>
					{shared ? (
						<label className="flex items-center gap-2 text-sm">
							<input type="checkbox" checked={own} onChange={(e) => setOwn(e.target.checked)} />
							{m.ECN_USE_OWN_APP}
						</label>
					) : (
						<p className={MUTED}>{m.ECN_NOT_OFFERED(m.ECN_PROVIDERS.microsoft)}</p>
					)}
					{own ? (
						<div className="grid gap-3 md:grid-cols-3">
							{field("tenantId", m.ECN_TENANT_ID)}
							{field("clientId", m.ECN_CLIENT_ID)}
							{field("clientSecret", m.ECN_CLIENT_SECRET, "password")}
							<p className={`${MUTED} md:col-span-3`}>{m.ECN_SECRET_HINT}</p>
						</div>
					) : null}
				</>
			) : (
				<>
					{!offer.available.googlePush ? <p className="text-sm text-amber-700 dark:text-amber-300">{m.ECN_REFUSED.push_not_configured}</p> : null}
					<div className="grid gap-3 md:grid-cols-2">
						{field("domain", m.ECN_DOMAIN)}
						{field("adminEmail", m.ECN_ADMIN_EMAIL, "email")}
					</div>
					<div className="space-y-1">
						<Label htmlFor={`ecn-google-key`} className="text-xs">
							{m.ECN_SA_KEY}
						</Label>
						<textarea id="ecn-google-key" rows={3} spellCheck={false} autoComplete="off" className={`${INPUT} font-mono text-xs`} value={f.serviceAccountKey} onChange={(e) => setF({ ...f, serviceAccountKey: e.target.value })} />
						<p className={MUTED}>{m.ECN_SA_KEY_HINT}</p>
					</div>
				</>
			)}
			<ModeSelect id={`ecn-${provider}-new-mode`} value={mode} disabled={busy} onChange={setMode} quarantineAllowed={offer.quarantineAllowed} />
			{problem ? (
				<p role="alert" className="text-sm text-red-600 dark:text-red-400">
					{problem}
				</p>
			) : null}
			<div className="flex justify-end gap-2">
				<Button size="sm" variant="outline" onClick={onCancel} disabled={busy}>
					{m.ECN_CANCEL}
				</Button>
				<Button size="sm" onClick={submit} disabled={busy}>
					{busy && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
					{m.ECN_CONNECT}
				</Button>
			</div>
		</div>
	);
}

function ConnectorPanel({ c, offer, reload }: { c: EmailConnectorView; offer: EmailConnectorsOverview; reload: () => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState<string | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const disabled = !offer.canManage || !!busy;
	const sharedMs = c.provider === "microsoft" && c.credentials === "shared";
	const act = async (key: string, run: () => Promise<{ ok: boolean; err?: string; consentUrl?: string | null; done?: string }>) => {
		setBusy(key);
		setProblem(null);
		const r = await run();
		setBusy(null);
		if (!r.ok) return setProblem(r.err ?? m.OPERATION_FAILED);
		if (r.consentUrl) {
			navigation.to(r.consentUrl);
			return;
		}
		if (r.done) toast.success(r.done);
		reload();
	};
	const setMode = (mode: EmailConnectorMode) =>
		act("mode", async () => {
			const res = await fetchPatch(`${EMAIL_CONNECTORS_API}/${c.id}`, { mode });
			return res.ok ? { ok: true, consentUrl: res.body?.consentUrl ?? null, done: m.ECN_SAVED } : { ok: false, err: res.err };
		});
	const sync = () =>
		act("sync", async () => {
			const res = await sendJson<{ summary: { mailboxes: number; processed: number; flagged: number } }>("POST", `${EMAIL_CONNECTORS_API}/${c.id}/sync`);
			return res.ok ? { ok: true, done: m.ECN_SYNC_DONE(res.body.summary.mailboxes, res.body.summary.processed, res.body.summary.flagged) } : { ok: false, err: res.err };
		});
	const consent = () =>
		act("consent", async () => {
			const res = await sendJson<{ consentUrl: string | null }>("POST", EMAIL_CONNECTORS_API, { provider: "microsoft", mode: c.mode });
			return res.ok ? { ok: true, consentUrl: res.body.consentUrl } : { ok: false, err: res.err };
		});
	const disconnect = () => {
		if (!window.confirm(m.ECN_DISCONNECT_CONFIRM(m.ECN_PROVIDERS[c.provider]))) return;
		act("disconnect", async () => {
			const res = await sendJson("DELETE", `${EMAIL_CONNECTORS_API}/${c.id}`);
			return res.ok ? { ok: true, done: m.ECN_SAVED } : { ok: false, err: res.err };
		});
	};
	const needsConsent = sharedMs && (c.status === "pending" || c.health.some((h) => h.code === "consent_revoked"));
	const needsWrite = modeNeedsWrite(c.mode) && !c.writeAccess;
	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-center gap-2">
				<span className={`rounded-full px-2 py-0.5 text-xs font-medium ${PILL[c.status] ?? PILL.pending}`}>{m.ECN_STATUSES[c.status] ?? c.status}</span>
				{c.tenant ? <span className={MUTED}>{m.ECN_TENANT(c.tenant)}</span> : null}
				<span className={MUTED}>{m.ECN_CREDENTIALS[c.credentials]}</span>
				<span className={MUTED}>{m.ECN_WRITE_ACCESS(c.writeAccess)}</span>
				<span className={MUTED}>{m.ECN_MAILBOXES(c.mailboxes)}</span>
				<span className={MUTED}>{m.ECN_LAST_SYNC(when(c.lastSyncAt))}</span>
			</div>
			{c.health.length ? (
				<ul className="space-y-1" aria-label={m.ECN_STATUSES.needs_attention}>
					{c.health.map((h) => (
						<li key={h.code} className="text-sm text-amber-800 dark:text-amber-300">
							{(m.ECN_HEALTH[h.code] ?? (() => h.code))(h.mailboxes)}
						</li>
					))}
				</ul>
			) : c.status === "connected" ? (
				<p className="text-sm text-emerald-700 dark:text-emerald-300">{m.ECN_HEALTHY}</p>
			) : null}
			<ModeSelect id={`ecn-${c.id}-mode`} value={c.mode} disabled={disabled} onChange={setMode} quarantineAllowed={offer.quarantineAllowed} />
			{problem ? (
				<p role="alert" className="text-sm text-red-600 dark:text-red-400">
					{problem}
				</p>
			) : null}
			{offer.canManage ? (
				<div className="flex flex-wrap justify-end gap-2">
					{needsConsent ? (
						<Button size="sm" variant="outline" onClick={consent} disabled={disabled}>
							{m.ECN_RECONNECT}
						</Button>
					) : null}
					{needsWrite && sharedMs ? (
						<Button size="sm" variant="outline" onClick={() => setMode(c.mode)} disabled={disabled}>
							{m.ECN_GRANT_WRITE}
						</Button>
					) : null}
					<Button size="sm" variant="outline" onClick={sync} disabled={disabled || c.status === "pending"}>
						{busy === "sync" && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
						{m.ECN_SYNC}
					</Button>
					<Button size="sm" variant="outline" onClick={disconnect} disabled={disabled}>
						{m.ECN_DISCONNECT}
					</Button>
				</div>
			) : null}
		</div>
	);
}

/** PATCH, which sendJson does not offer. */
async function fetchPatch(url: string, body: unknown): Promise<{ ok: true; body: { consentUrl?: string | null } | null } | { ok: false; err: string }> {
	const { getRequestHeaders } = await import("@/utils/api");
	try {
		const res = await fetch(url, { method: "PATCH", headers: getRequestHeaders({ "Content-Type": "application/json" }), body: JSON.stringify(body) });
		const json = (await res.json().catch(() => null)) as { err?: string; consentUrl?: string | null } | null;
		return res.ok ? { ok: true, body: json } : { ok: false, err: json?.err || getMessage().OPERATION_FAILED };
	} catch {
		return { ok: false, err: getMessage().OPERATION_FAILED };
	}
}

export default function EmailConnectors() {
	const m = getMessage();
	const view = useJson<EmailConnectorsOverview>(EMAIL_CONNECTORS_API);
	const [connecting, setConnecting] = useState<EmailConnectorProvider | null>(null);
	const [result, setResult] = useState<string | null>(null);
	useEffect(() => {
		const r = new URLSearchParams(window.location.search).get("connector");
		if (r && m.ECN_CONSENT_RESULT[r]) setResult(r);
	}, [m]);

	const body = (() => {
		if (view.loading && !view.data) return <div className="h-24 w-full animate-pulse bg-stone-100 dark:bg-stone-900" />;
		if (view.error && !view.data)
			return (
				<div className="flex items-center justify-between gap-4">
					<p className="text-sm text-red-600 dark:text-red-400">{view.error || m.ECN_LOAD_FAILED}</p>
					<Button size="sm" variant="outline" onClick={view.reload}>
						{m.ECN_RETRY}
					</Button>
				</div>
			);
		const offer = view.data;
		if (!offer) return null;
		return (
			<div className="space-y-4">
				{!offer.canManage ? <p className={MUTED}>{m.ECN_READ_ONLY}</p> : null}
				{PROVIDERS.map((provider) => {
					const c = offer.connectors.find((x) => x.provider === provider);
					return (
						<section key={provider} className="space-y-2 rounded-lg border border-stone-200 p-4 dark:border-stone-800" aria-label={m.ECN_PROVIDERS[provider]}>
							<div className="flex items-center justify-between gap-2">
								<h3 className="text-sm font-semibold">{m.ECN_PROVIDERS[provider]}</h3>
								{!c && offer.canManage && connecting !== provider ? (
									<Button size="sm" onClick={() => setConnecting(provider)}>
										{provider === "microsoft" ? m.ECN_CONNECT_MICROSOFT : m.ECN_CONNECT_GOOGLE}
									</Button>
								) : null}
							</div>
							{c ? <ConnectorPanel c={c} offer={offer} reload={view.reload} /> : connecting === provider ? <ConnectForm provider={provider} offer={offer} onCancel={() => setConnecting(null)} onDone={() => (setConnecting(null), view.reload())} /> : <p className={MUTED}>{m.ECN_STATUSES.disconnected}</p>}
						</section>
					);
				})}
			</div>
		);
	})();

	return (
		<Card className="w-full max-w-3xl">
			<CardContent className="space-y-4 pt-6">
				<div className="space-y-1">
					<h2 className="text-base font-semibold">{m.ECN_TITLE}</h2>
					<p className={MUTED}>{m.ECN_DESCRIPTION}</p>
				</div>
				{result ? (
					<p role="status" className="rounded-md bg-stone-50 p-2 text-sm dark:bg-stone-900">
						{m.ECN_CONSENT_RESULT[result]}
					</p>
				) : null}
				{body}
			</CardContent>
		</Card>
	);
}
