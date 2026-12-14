"use client";

import { useEffect, useMemo, useState } from "react";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import getMessage from "@/constants/messages";
import {
	CONFIG_FIELDS,
	EXTERNAL_FIREWALL_PROVIDERS,
	SECRET_FIELD,
	UNVERIFIED_PROVIDERS,
	type EnvironmentRef,
	type ExternalFirewallProvider,
	type ExternalFirewallView,
} from "@/lib/platform/external-firewalls/model";
import { setupSnippets } from "@/lib/platform/external-firewalls/setup";
import { firewallApi, HELP, LABEL, providerLabel } from "./shared";

type Props = {
	open: boolean;
	onClose: () => void;
	onSaved: (firewall: ExternalFirewallView) => void;
	firewall?: ExternalFirewallView | null;
	environments: EnvironmentRef[];
	awsPrincipalArn: string | null;
};

export function Snippet({ label, text }: { label: string; text: string }) {
	const m = getMessage();
	return (
		<div className="space-y-1">
			<div className="flex items-center justify-between">
				<span className={HELP}>{label}</span>
				<Button
					size="sm"
					variant="ghost"
					onClick={() => navigator.clipboard?.writeText(text).then(() => toast.success(m.EXTFW_COPIED), () => undefined)}
				>
					<Copy className="mr-1 h-3.5 w-3.5" />
					{m.EXTFW_COPY}
				</Button>
			</div>
			<pre className="max-h-48 overflow-auto rounded-sm bg-white p-2 text-xs text-stone-800 dark:bg-stone-950 dark:text-stone-200">{text}</pre>
		</div>
	);
}

export function SetupPanel({ provider, config, externalId, awsPrincipalArn }: { provider: ExternalFirewallProvider; config: Record<string, unknown>; externalId: string | null; awsPrincipalArn: string | null }) {
	const m = getMessage();
	const snippets = setupSnippets(provider, config as never, externalId, awsPrincipalArn);
	return (
		<div className="space-y-2 rounded-md border border-stone-200 bg-stone-50 p-3 text-sm dark:border-stone-800 dark:bg-stone-900/60">
			<p className={LABEL}>{m.EXTFW_SETUP_TITLE}</p>
			<p className={HELP}>{m.EXTFW_SETUP_BODY[provider]}</p>
			{snippets.map((s) => (
				<Snippet key={s.label} label={m.EXTFW_SNIPPET_LABEL[s.label]} text={s.text} />
			))}
		</div>
	);
}

export default function FirewallForm({ open, onClose, onSaved, firewall, environments, awsPrincipalArn }: Props) {
	const m = getMessage();
	const editing = !!firewall;
	const [provider, setProvider] = useState<ExternalFirewallProvider>(firewall?.provider ?? "cloudflare");
	const [name, setName] = useState(firewall?.name ?? "");
	const [config, setConfig] = useState<Record<string, string>>({});
	const [secret, setSecret] = useState("");
	const [envIds, setEnvIds] = useState<string[]>(firewall?.environments.map((e) => e.id) ?? []);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!open) return;
		setProvider(firewall?.provider ?? "cloudflare");
		setName(firewall?.name ?? "");
		setConfig(Object.fromEntries(Object.entries(firewall?.config ?? {}).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : String(v)])));
		setSecret("");
		// Zero-config default: a new firewall protects every environment of the organization.
		setEnvIds(firewall ? firewall.environments.map((e) => e.id) : environments.map((e) => e.id));
		setError(null);
	}, [open, firewall, environments]);

	const fields = CONFIG_FIELDS[provider];
	const secretField = SECRET_FIELD[provider];
	const projects = useMemo(() => {
		const out = new Map<string, { name: string; envs: EnvironmentRef[] }>();
		for (const e of environments) out.set(e.projectId, { name: e.projectName, envs: [...(out.get(e.projectId)?.envs ?? []), e] });
		return Array.from(out.entries());
	}, [environments]);

	const save = async () => {
		setSaving(true);
		setError(null);
		const body: Record<string, unknown> = {
			name,
			provider,
			environmentIds: envIds,
			enabled: firewall?.enabled ?? true,
			config: Object.fromEntries(
				fields.filter((f) => config[f.key]?.trim()).map((f) => [f.key, f.list ? config[f.key].split(/[\s,]+/).filter(Boolean) : config[f.key].trim()])
			),
		};
		if (secret.trim()) body.secret = secret.trim();
		try {
			const res = await firewallApi<{ firewall: ExternalFirewallView }>(editing ? `/api/external-firewalls/${firewall!.id}` : "/api/external-firewalls", {
				method: editing ? "PATCH" : "POST",
				body: JSON.stringify(body),
			});
			toast.success(editing ? m.EXTFW_SAVED : m.EXTFW_ADDED);
			onSaved(res.firewall);
		} catch (e) {
			setError(e instanceof Error ? e.message : m.EXTFW_ACTION_FAILED);
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>{editing ? m.EXTFW_EDIT_TITLE : m.EXTFW_ADD_TITLE}</DialogTitle>
					<DialogDescription>{m.EXTFW_FORM_BODY}</DialogDescription>
				</DialogHeader>
				<div className="space-y-4 text-sm">
					<label className="block space-y-1">
						<span className={LABEL}>{m.EXTFW_FIELD_PROVIDER}</span>
						<Select value={provider} onValueChange={(v) => setProvider(v as ExternalFirewallProvider)} disabled={editing}>
							<SelectTrigger>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{EXTERNAL_FIREWALL_PROVIDERS.map((p) => (
									<SelectItem key={p} value={p}>
										{providerLabel(p)}
										{UNVERIFIED_PROVIDERS.includes(p) ? ` (${m.EXTFW_UNVERIFIED_SHORT})` : ""}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<span className={HELP}>{m.EXTFW_PROVIDER_HELP[provider]}</span>
					</label>
					<label className="block space-y-1">
						<span className={LABEL}>{m.EXTFW_FIELD_NAME}</span>
						<Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder={m.EXTFW_FIELD_NAME_PLACEHOLDER} />
					</label>
					{fields.map((f) => (
						<label key={f.key} className="block space-y-1">
							<span className={LABEL}>
								{m.EXTFW_FIELD_LABEL[f.key] ?? f.key}
								{f.required ? "" : ` ${m.EXTFW_OPTIONAL}`}
							</span>
							{f.choices ? (
								<Select value={config[f.key] ?? ""} onValueChange={(v) => setConfig((c) => ({ ...c, [f.key]: v }))}>
									<SelectTrigger>
										<SelectValue placeholder={m.EXTFW_CHOOSE} />
									</SelectTrigger>
									<SelectContent>
										{f.choices.map((choice) => (
											<SelectItem key={choice} value={choice}>
												{choice}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							) : (
								<Input value={config[f.key] ?? ""} onChange={(e) => setConfig((c) => ({ ...c, [f.key]: e.target.value }))} />
							)}
							{m.EXTFW_FIELD_HELP[f.key] ? <span className={HELP}>{m.EXTFW_FIELD_HELP[f.key]}</span> : null}
						</label>
					))}
					{secretField ? (
						<label className="block space-y-1">
							<span className={LABEL}>{m.EXTFW_FIELD_LABEL[secretField]}</span>
							{secretField === "serviceAccountKey" ? (
								<Textarea value={secret} rows={4} onChange={(e) => setSecret(e.target.value)} placeholder={firewall?.hasSecret ? m.EXTFW_SECRET_KEEP : ""} autoComplete="off" spellCheck={false} />
							) : (
								<Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={firewall?.hasSecret ? m.EXTFW_SECRET_KEEP : ""} autoComplete="off" />
							)}
							<span className={HELP}>{m.EXTFW_SECRET_HELP}</span>
						</label>
					) : null}
					<div className="space-y-2">
						<span className={LABEL}>{m.EXTFW_FIELD_ENVIRONMENTS}</span>
						<p className={HELP}>{m.EXTFW_ENVIRONMENTS_HELP}</p>
						{projects.length ? (
							<div className="max-h-48 space-y-2 overflow-y-auto rounded-md border border-stone-200 p-2 dark:border-stone-800">
								{projects.map(([projectId, project]) => (
									<div key={projectId}>
										<p className="text-xs font-medium text-stone-600 dark:text-stone-300">{project.name}</p>
										{project.envs.map((e) => (
											<label key={e.id} className="flex items-center gap-2 py-0.5">
												<Checkbox checked={envIds.includes(e.id)} onCheckedChange={(v) => setEnvIds((ids) => (v ? [...ids, e.id] : ids.filter((x) => x !== e.id)))} />
												<span className="text-stone-800 dark:text-stone-200">{e.name}</span>
											</label>
										))}
									</div>
								))}
							</div>
						) : (
							<p className={HELP}>{m.EXTFW_NO_ENVIRONMENTS}</p>
						)}
					</div>
					<SetupPanel provider={provider} config={config} externalId={firewall?.externalId ?? null} awsPrincipalArn={awsPrincipalArn} />
					{error ? <p className="rounded-md bg-red-50 p-2 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-300">{error}</p> : null}
				</div>
				<DialogFooter>
					<Button variant="outline" onClick={onClose} disabled={saving}>
						{m.EXTFW_CANCEL}
					</Button>
					<Button onClick={save} disabled={saving || !name.trim()}>
						{saving ? m.EXTFW_SAVING : editing ? m.EXTFW_SAVE : m.EXTFW_ADD}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
