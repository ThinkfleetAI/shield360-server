"use client";

// SHIELD: identity-aware access — Security → Identity providers: the
// OpenID Connect providers people sign in with at Shield360 Edge, the
// redirect URI to register with them, and the public keys apps verify Edge's
// identity assertion with. The routes authorize and check everything again
// (a client secret is never sent back); this only shows and edits.

import { useCallback, useEffect, useState } from "react";
import { Copy, KeyRound, Pencil, Plus, RefreshCw, Trash2, UserRoundX } from "lucide-react";
import { toast } from "sonner";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { SlideoutMenu } from "@/components/application/slideout-menus/slideout-menu";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Toggle } from "@/components/base/toggle/toggle";
import getMessage from "@/constants/messages";
import { IDP_PRESETS, PRESET_DEFAULTS, type IdentityProviderView, type IdpPreset } from "@/lib/security/identity-providers/model";
import { api } from "@/components/(playground)/security/rules/rule-text";

const SELECT = "h-9 w-full rounded-lg bg-bg-primary px-3 text-sm text-text-primary ring-1 ring-border-primary outline-hidden focus:ring-2 focus:ring-brand";
const HINT = "text-xs text-tertiary";
const TH = "px-3 py-2 text-left text-xs font-medium text-tertiary";
const TD = "px-3 py-2 align-top text-sm text-text-secondary";

type View = {
	providers: IdentityProviderView[];
	assertionKeys: unknown[];
	keysRotatedAt: string | null;
	paths: { callback: string; jwks: string; logout: string };
	canManage: boolean;
};

type Form = {
	id: string | null;
	slug: string;
	name: string;
	preset: IdpPreset;
	issuer: string;
	clientId: string;
	clientSecret: string;
	removeSecret: boolean;
	hasSecret: boolean;
	scopes: string;
	groupsClaim: string;
	enabled: boolean;
};

const emptyForm = (): Form => ({ id: null, slug: "", name: "", preset: "okta", issuer: "", clientId: "", clientSecret: "", removeSecret: false, hasSecret: false, scopes: PRESET_DEFAULTS.okta.scopes.join(" "), groupsClaim: PRESET_DEFAULTS.okta.groupsClaim, enabled: true });

const formOf = (p: IdentityProviderView): Form => ({ id: p.id, slug: p.slug, name: p.name, preset: p.preset, issuer: p.issuer, clientId: p.clientId, clientSecret: "", removeSecret: false, hasSecret: p.hasClientSecret, scopes: p.scopes.join(" "), groupsClaim: p.groupsClaim, enabled: p.enabled });

export default function IdentityProviders() {
	const m = getMessage();
	const [view, setView] = useState<View | null>(null);
	const [failed, setFailed] = useState(false);
	const [form, setForm] = useState<Form | null>(null);
	const [confirm, setConfirm] = useState<{ text: string; run: () => Promise<void> } | null>(null);

	const load = useCallback(async () => {
		setFailed(false);
		const res = await api<View>("GET", "/api/security/identity-providers");
		if (res.ok) setView(res.data);
		else setFailed(true);
	}, []);
	useEffect(() => {
		load();
	}, [load]);

	const rotate = (what: "signing" | "sessions") =>
		setConfirm({
			text: what === "signing" ? m.IDP_ROTATE_SIGNING_CONFIRM : m.IDP_ROTATE_SESSIONS_CONFIRM,
			run: async () => {
				const res = await api<{ assertionKeys: unknown[]; keysRotatedAt: string }>("POST", "/api/security/identity-providers/keys", { rotate: what });
				if (!res.ok) return void toast.error(res.err);
				toast.success(m.IDP_ROTATED);
				await load();
			},
		});
	const remove = (p: IdentityProviderView) =>
		setConfirm({
			text: m.IDP_DELETE_CONFIRM(p.name),
			run: async () => {
				const res = await api("DELETE", `/api/security/identity-providers/${p.id}`);
				if (!res.ok) return void toast.error(res.err);
				toast.success(m.IDP_DELETED);
				await load();
			},
		});
	const copyKeys = async () => {
		try {
			await navigator.clipboard.writeText(JSON.stringify({ keys: view?.assertionKeys ?? [] }, null, 2));
			toast.success(m.IDP_KEYS_COPIED);
		} catch {
			toast.error(m.OPERATION_FAILED);
		}
	};

	if (failed)
		return (
			<div role="alert" className="flex flex-col items-start gap-3 rounded-xl p-6 ring-1 ring-border-secondary">
				<p className="text-sm text-error-primary">{m.IDP_LOAD_FAILED}</p>
				<Button size="sm" color="secondary" onPress={load}>
					{m.IDP_RETRY}
				</Button>
			</div>
		);
	if (!view)
		return (
			<div className="flex flex-col gap-3" aria-busy="true">
				{[0, 1, 2].map((i) => (
					<div key={i} className="h-12 animate-pulse rounded-lg bg-bg-secondary" />
				))}
			</div>
		);

	return (
		<div className="flex flex-col gap-6">
			<p className="max-w-3xl text-sm text-tertiary">{m.IDP_DESCRIPTION}</p>
			{!view.canManage ? <p className="text-sm text-tertiary">{m.IDP_NO_MANAGE}</p> : null}

			<section className="flex flex-col gap-3">
				<div className="flex items-center justify-between gap-2">
					<h2 className="text-md font-semibold text-text-primary">{m.IDP_TITLE}</h2>
					<Button size="sm" color="primary" iconLeading={Plus} isDisabled={!view.canManage} onPress={() => setForm(emptyForm())}>
						{m.IDP_ADD}
					</Button>
				</div>
				{view.providers.length === 0 ? (
					<div className="flex flex-col items-start gap-2 rounded-xl p-6 ring-1 ring-border-secondary">
						<h3 className="text-sm font-semibold text-text-primary">{m.IDP_EMPTY_TITLE}</h3>
						<p className="text-sm text-tertiary">{m.IDP_EMPTY_BODY}</p>
					</div>
				) : (
					<div className="overflow-x-auto rounded-xl ring-1 ring-border-secondary">
						<table className="w-full min-w-[40rem]">
							<thead className="bg-bg-secondary">
								<tr>
									<th className={TH}>{m.IDP_COL_PROVIDER}</th>
									<th className={TH}>{m.IDP_COL_ISSUER}</th>
									<th className={TH}>{m.IDP_COL_USED_BY}</th>
									<th className={TH}>{m.IDP_COL_STATUS}</th>
									<th className={TH}>
										<span className="sr-only">{m.IDP_EDIT}</span>
									</th>
								</tr>
							</thead>
							<tbody>
								{view.providers.map((p) => (
									<tr key={p.id} className="border-t border-border-secondary">
										<td className={TD}>
											<div className="flex flex-col">
												<span className="font-medium text-text-primary">{p.name}</span>
												<span className="font-mono text-xs text-tertiary">
													{p.slug} · {m.IDP_PRESET_LABELS[p.preset]}
												</span>
											</div>
										</td>
										<td className={`${TD} font-mono text-xs break-all`}>
											{p.issuer}
											{p.discovery && p.discovery.pkceS256 === null ? <p className={HINT}>{m.IDP_PKCE_UNKNOWN}</p> : null}
										</td>
										<td className={TD}>{m.IDP_USED_BY(p.usedBy)}</td>
										<td className={TD}>
											<Badge size="sm" color={p.enabled ? "success" : "gray"}>
												{p.enabled ? m.IDP_STATUS_ON : m.IDP_STATUS_OFF}
											</Badge>
										</td>
										<td className={`${TD} text-right`}>
											<div className="flex justify-end gap-1">
												<Button size="xs" color="tertiary" iconLeading={Pencil} aria-label={m.IDP_EDIT} isDisabled={!view.canManage} onPress={() => setForm(formOf(p))} />
												<Button size="xs" color="tertiary" iconLeading={Trash2} aria-label={m.IDP_DELETE} isDisabled={!view.canManage || p.usedBy > 0} onPress={() => remove(p)} />
											</div>
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
				<p className={HINT}>{m.IDP_SAML_NOTE}</p>
			</section>

			<section className="flex flex-col gap-2 rounded-xl p-4 ring-1 ring-border-secondary">
				<h2 className="text-sm font-semibold text-text-primary">{m.IDP_REDIRECT_TITLE}</h2>
				<code className="rounded-md bg-bg-secondary px-2 py-1 font-mono text-xs break-all text-text-primary">{`https://<app host>${view.paths.callback}`}</code>
				<p className={HINT}>{m.IDP_REDIRECT_HINT}</p>
			</section>

			<section className="flex flex-col gap-3 rounded-xl p-4 ring-1 ring-border-secondary">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<h2 className="flex items-center gap-2 text-sm font-semibold text-text-primary">
						<KeyRound className="size-4" aria-hidden />
						{m.IDP_KEYS_TITLE}
					</h2>
					<div className="flex flex-wrap gap-2">
						<Button size="xs" color="secondary" iconLeading={Copy} isDisabled={!view.assertionKeys.length} onPress={copyKeys}>
							{m.IDP_KEYS_COPY}
						</Button>
						<Button size="xs" color="secondary" iconLeading={RefreshCw} isDisabled={!view.canManage || !view.assertionKeys.length} onPress={() => rotate("signing")}>
							{m.IDP_ROTATE_SIGNING}
						</Button>
						<Button size="xs" color="secondary-destructive" iconLeading={UserRoundX} isDisabled={!view.canManage || !view.assertionKeys.length} onPress={() => rotate("sessions")}>
							{m.IDP_ROTATE_SESSIONS}
						</Button>
					</div>
				</div>
				<p className={HINT}>{m.IDP_KEYS_HINT}</p>
				{view.assertionKeys.length ? (
					<pre className="max-h-48 overflow-auto rounded-md bg-bg-secondary p-2 font-mono text-xs text-text-secondary">{JSON.stringify({ keys: view.assertionKeys }, null, 2)}</pre>
				) : (
					<p className={HINT}>{m.IDP_KEYS_NONE}</p>
				)}
			</section>

			{form ? (
				<ProviderEditor
					form={form}
					callback={view.paths.callback}
					onClose={() => setForm(null)}
					onSaved={async () => {
						setForm(null);
						toast.success(m.IDP_SAVED);
						await load();
					}}
				/>
			) : null}
			{confirm ? <ConfirmDialog text={confirm.text} onCancel={() => setConfirm(null)} onConfirm={async () => {
				const run = confirm.run;
				setConfirm(null);
				await run();
			}} /> : null}
		</div>
	);
}

function ProviderEditor({ form, callback, onClose, onSaved }: { form: Form; callback: string; onClose: () => void; onSaved: () => void }) {
	const m = getMessage();
	const [f, setF] = useState<Form>(form);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
	const choosePreset = (preset: IdpPreset) => setF((x) => ({ ...x, preset, scopes: PRESET_DEFAULTS[preset].scopes.join(" "), groupsClaim: PRESET_DEFAULTS[preset].groupsClaim }));
	const save = async () => {
		setSaving(true);
		setError(null);
		const body: Record<string, unknown> = {
			name: f.name,
			preset: f.preset,
			issuer: f.issuer.trim(),
			clientId: f.clientId,
			scopes: f.scopes.split(/[\s,]+/).filter(Boolean),
			groupsClaim: f.groupsClaim.trim(),
			enabled: f.enabled,
		};
		if (f.removeSecret) body.clientSecret = null;
		else if (f.clientSecret) body.clientSecret = f.clientSecret;
		if (!f.id) body.slug = f.slug.trim();
		const res = f.id ? await api("PATCH", `/api/security/identity-providers/${f.id}`, body) : await api("POST", "/api/security/identity-providers", body);
		setSaving(false);
		if (res.ok) onSaved();
		else setError(res.err);
	};
	return (
		<SlideoutMenu isOpen isDismissable onOpenChange={(open) => (open ? undefined : onClose())} className="max-w-xl" dialogClassName="gap-4" aria-label={f.id ? m.IDP_EDIT : m.IDP_ADD}>
			<SlideoutMenu.Header onClose={onClose} closeLabel={m.SR_CLOSE} className="pr-12">
				<h2 className="text-lg font-semibold text-text-primary">{f.id ? m.IDP_EDIT : m.IDP_ADD}</h2>
			</SlideoutMenu.Header>
			<SlideoutMenu.Content className="gap-4 pb-6">
				<label className="flex flex-col gap-1">
					<span className="text-sm font-medium text-text-secondary">{m.IDP_FIELD_PRESET}</span>
					<select className={SELECT} value={f.preset} onChange={(e) => choosePreset(e.target.value as IdpPreset)}>
						{IDP_PRESETS.map((p) => (
							<option key={p} value={p}>
								{m.IDP_PRESET_LABELS[p]}
							</option>
						))}
					</select>
				</label>
				<p className="rounded-lg bg-bg-secondary p-3 text-xs text-text-secondary">{m.IDP_PRESET_HELP[f.preset]}</p>
				<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
					<Input size="sm" label={m.IDP_FIELD_NAME} value={f.name} onChange={(v) => set("name", v)} maxLength={80} />
					<Input size="sm" label={m.IDP_FIELD_SLUG} hint={m.IDP_FIELD_SLUG_HINT} value={f.slug} isDisabled={!!f.id} onChange={(v) => set("slug", v.toLowerCase())} maxLength={32} />
				</div>
				<Input size="sm" label={m.IDP_FIELD_ISSUER} placeholder={PRESET_DEFAULTS[f.preset].issuerExample} value={f.issuer} onChange={(v) => set("issuer", v)} maxLength={512} />
				<Input size="sm" label={m.IDP_FIELD_CLIENT_ID} value={f.clientId} onChange={(v) => set("clientId", v)} maxLength={256} />
				<Input size="sm" type="password" label={m.IDP_FIELD_CLIENT_SECRET} hint={f.hasSecret ? m.IDP_FIELD_CLIENT_SECRET_STORED : m.IDP_FIELD_CLIENT_SECRET_HINT} value={f.clientSecret} isDisabled={f.removeSecret} onChange={(v) => set("clientSecret", v)} autoComplete="new-password" />
				{f.hasSecret ? <Toggle size="sm" label={m.IDP_FIELD_CLIENT_SECRET_REMOVE} isSelected={f.removeSecret} onChange={(v) => set("removeSecret", v)} /> : null}
				<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
					<Input size="sm" label={m.IDP_FIELD_SCOPES} value={f.scopes} onChange={(v) => set("scopes", v)} />
					<Input size="sm" label={m.IDP_FIELD_GROUPS_CLAIM} value={f.groupsClaim} onChange={(v) => set("groupsClaim", v)} maxLength={64} />
				</div>
				<Toggle size="sm" label={m.IDP_FIELD_ENABLED} isSelected={f.enabled} onChange={(v) => set("enabled", v)} />
				<div className="flex flex-col gap-1">
					<span className="text-sm font-medium text-text-secondary">{m.IDP_REDIRECT_TITLE}</span>
					<code className="rounded-md bg-bg-secondary px-2 py-1 font-mono text-xs break-all text-text-primary">{`https://<app host>${callback}`}</code>
				</div>
				{error ? (
					<p role="alert" className="text-sm text-error-primary">
						{error}
					</p>
				) : null}
			</SlideoutMenu.Content>
			<SlideoutMenu.Footer className="flex justify-end gap-2">
				<Button size="sm" color="secondary" onPress={onClose}>
					{m.IDP_CANCEL}
				</Button>
				<Button size="sm" color="primary" isLoading={saving} onPress={save}>
					{saving ? m.IDP_SAVING : m.IDP_SAVE}
				</Button>
			</SlideoutMenu.Footer>
		</SlideoutMenu>
	);
}

function ConfirmDialog({ text, onConfirm, onCancel }: { text: string; onConfirm: () => void; onCancel: () => void }) {
	const m = getMessage();
	return (
		<ModalOverlay isOpen isDismissable onOpenChange={(open) => (open ? undefined : onCancel())} className="fixed inset-0 z-50 flex min-h-dvh items-center justify-center bg-overlay/70 p-4">
			<Modal className="w-full max-w-md rounded-xl bg-bg-primary shadow-xl ring-1 ring-border-secondary">
				<Dialog role="alertdialog" className="flex flex-col gap-4 p-5 outline-hidden">
					<Heading slot="title" className="text-md font-semibold text-text-primary">
						{m.IDP_TITLE}
					</Heading>
					<p className="text-sm text-text-secondary">{text}</p>
					<div className="flex justify-end gap-2">
						<Button size="sm" color="secondary" onPress={onCancel}>
							{m.IDP_CANCEL}
						</Button>
						<Button size="sm" color="primary-destructive" onPress={onConfirm}>
							{m.IDP_CONFIRM}
						</Button>
					</div>
				</Dialog>
			</Modal>
		</ModalOverlay>
	);
}
