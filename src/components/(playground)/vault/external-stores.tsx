"use client";

// Managing the external secrets stores vault entries can point at.
//
// A store's credentials are write-only here: the list says which credential
// fields are set, never their values, and leaving a field blank on edit keeps
// what was saved. With no credentials at all, the store is reached through
// the workload's own identity (IRSA, managed identity, workload identity,
// Kubernetes auth) — the arrangement to prefer.

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Plus, Server, Trash2, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
	SheetTrigger,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

export type Provider = "aws" | "hashicorp" | "azure" | "gcp";

export type ExternalStore = {
	id: string;
	name: string;
	provider: Provider;
	settings: Record<string, unknown>;
	credentialFields: string[];
};

type Field = {
	key: string;
	label: string;
	placeholder?: string;
	help?: string;
	kind?: "text" | "secret" | "textarea" | "switch" | "select";
	options?: { value: string; label: string }[];
	/** Shown only when another setting has this value. */
	when?: { key: string; value: string };
	required?: boolean;
};

export const PROVIDER_LABELS: Record<Provider, string> = {
	aws: "AWS Secrets Manager",
	hashicorp: "HashiCorp Vault",
	azure: "Azure Key Vault",
	gcp: "GCP Secret Manager",
};

const SETTINGS: Record<Provider, Field[]> = {
	aws: [
		{ key: "region", label: "Region", placeholder: "us-east-2", required: true },
		{
			key: "roleArn",
			label: "Role to assume",
			placeholder: "arn:aws:iam::123456789012:role/shield360-secrets-read",
			help: "Recommended. A role in your account that grants secretsmanager:GetSecretValue. Leave blank to use this server's own IAM identity.",
		},
		{ key: "externalId", label: "External ID", help: "If the role's trust policy requires one." },
	],
	hashicorp: [
		{ key: "address", label: "Address", placeholder: "https://vault.internal:8200", required: true },
		{ key: "mount", label: "KV v2 mount", placeholder: "secret" },
		{ key: "namespace", label: "Namespace", help: "Vault Enterprise only." },
		{
			key: "authMethod",
			label: "Sign in with",
			kind: "select",
			options: [
				{ value: "token", label: "Token" },
				{ value: "kubernetes", label: "Kubernetes service account" },
			],
		},
		{ key: "kubernetesRole", label: "Vault role", when: { key: "authMethod", value: "kubernetes" } },
		{ key: "kubernetesMount", label: "Kubernetes auth mount", placeholder: "kubernetes", when: { key: "authMethod", value: "kubernetes" } },
		{ key: "allowPrivateNetwork", label: "Allow a private network address", kind: "switch" },
		{ key: "allowHttp", label: "Allow plain HTTP", kind: "switch" },
	],
	azure: [
		{ key: "vaultUrl", label: "Vault URL", placeholder: "https://my-vault.vault.azure.net", required: true },
	],
	gcp: [{ key: "projectId", label: "Project ID", placeholder: "my-project", help: "Used when a secret is named by id rather than full resource name." }],
};

const CREDENTIALS: Record<Provider, Field[]> = {
	aws: [
		{ key: "accessKeyId", label: "Access key ID", kind: "secret" },
		{ key: "secretAccessKey", label: "Secret access key", kind: "secret" },
		{ key: "sessionToken", label: "Session token", kind: "secret" },
	],
	hashicorp: [{ key: "token", label: "Token", kind: "secret" }],
	azure: [
		{ key: "tenantId", label: "Tenant ID", kind: "secret" },
		{ key: "clientId", label: "Client ID", kind: "secret" },
		{ key: "clientSecret", label: "Client secret", kind: "secret" },
	],
	gcp: [{ key: "serviceAccountJson", label: "Service account key (JSON)", kind: "textarea" }],
};

const CREDENTIAL_HELP: Record<Provider, string> = {
	aws: "Only if this server has no IAM identity to use. A role (above) is better than keys.",
	hashicorp: "For token sign-in. Kubernetes sign-in needs no credential.",
	azure: "A service principal. Leave blank to use the managed or workload identity.",
	gcp: "Leave blank to use workload identity or application default credentials.",
};

function StoreDialog({
	open,
	onOpenChange,
	store,
	onSaved,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	store: ExternalStore | null;
	onSaved: () => void;
}) {
	const m = getMessage();
	const save = useFetchWrapper();
	const test = useFetchWrapper<{ ok: boolean; latencyMs: number; message?: string }>();
	const [provider, setProvider] = useState<Provider>(store?.provider || "aws");
	const [name, setName] = useState(store?.name || "");
	const [settings, setSettings] = useState<Record<string, unknown>>(store?.settings || {});
	const [credentials, setCredentials] = useState<Record<string, string>>({});
	const [cacheSeconds, setCacheSeconds] = useState(String(store?.settings.cacheSeconds ?? ""));
	const [testName, setTestName] = useState("");
	const [testResult, setTestResult] = useState<{ ok: boolean; latencyMs: number; message?: string } | null>(null);

	useEffect(() => {
		if (!open) return;
		setProvider(store?.provider || "aws");
		setName(store?.name || "");
		setSettings(store?.settings || { authMethod: "token" });
		setCredentials({});
		setCacheSeconds(String(store?.settings.cacheSeconds ?? ""));
		setTestName("");
		setTestResult(null);
	}, [open, store]);

	const visible = (field: Field) => !field.when || String(settings[field.when.key] ?? "token") === field.when.value;

	const submit = () => {
		const body = {
			name,
			provider,
			settings: { ...settings, ...(cacheSeconds !== "" ? { cacheSeconds: Number(cacheSeconds) } : {}) },
			// Blank fields are not sent, so an edit keeps saved credentials.
			credentials: Object.fromEntries(Object.entries(credentials).filter(([, v]) => v.trim())),
		};
		save.fireRequest({
			body: JSON.stringify(body),
			requestType: store ? "PUT" : "POST",
			url: store ? `/api/vault/stores/${store.id}` : "/api/vault/stores",
			successCb: () => {
				toast.success(m.VAULT_STORE_SAVED, { id: "vault-stores" });
				onSaved();
				onOpenChange(false);
			},
			failureCb: (err?: string) => toast.error(err || m.VAULT_STORE_SAVE_FAILED, { id: "vault-stores" }),
		});
	};

	const runTest = () => {
		if (!store) return;
		setTestResult(null);
		test.fireRequest({
			body: JSON.stringify({ name: testName }),
			requestType: "POST",
			url: `/api/vault/stores/${store.id}/test`,
			responseDataKey: "data",
			successCb: (result: { ok: boolean; latencyMs: number; message?: string }) => setTestResult(result),
			failureCb: (err?: string) => setTestResult({ ok: false, latencyMs: 0, message: err }),
		});
	};

	const renderField = (field: Field, target: "settings" | "credentials") => {
		if (!visible(field)) return null;
		const id = `${target}-${field.key}`;
		const saved = target === "credentials" && store?.credentialFields.includes(field.key);
		const value =
			target === "settings" ? String(settings[field.key] ?? "") : credentials[field.key] ?? "";
		const set = (next: unknown) =>
			target === "settings"
				? setSettings((s) => ({ ...s, [field.key]: next }))
				: setCredentials((c) => ({ ...c, [field.key]: String(next) }));
		return (
			<div key={id} className="flex flex-col gap-1">
				{field.kind === "switch" ? (
					<div className="flex items-center justify-between gap-2">
						<Label htmlFor={id} className="text-xs">{field.label}</Label>
						<Switch id={id} checked={settings[field.key] === true} onCheckedChange={(v) => set(v)} />
					</div>
				) : (
					<>
						<Label htmlFor={id} className="text-xs">
							{field.label}
							{field.required ? " *" : ""}
							{saved ? <span className="ml-2 text-emerald-600">{m.VAULT_STORE_CREDENTIAL_SET}</span> : null}
						</Label>
						{field.kind === "select" ? (
							<Select value={value || field.options?.[0]?.value} onValueChange={set}>
								<SelectTrigger id={id} className="h-8 text-xs">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{field.options?.map((o) => (
										<SelectItem key={o.value} value={o.value}>
											{o.label}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						) : field.kind === "textarea" ? (
							<Textarea
								id={id}
								rows={4}
								className="font-mono text-xs"
								placeholder={saved ? m.VAULT_STORE_KEEP_SAVED : field.placeholder}
								value={value}
								onChange={(e) => set(e.target.value)}
							/>
						) : (
							<Input
								id={id}
								className="h-8 text-xs"
								type={field.kind === "secret" ? "password" : "text"}
								autoComplete="off"
								placeholder={saved ? m.VAULT_STORE_KEEP_SAVED : field.placeholder}
								value={value}
								onChange={(e) => set(e.target.value)}
							/>
						)}
					</>
				)}
				{field.help && <p className="text-xs text-stone-500 dark:text-stone-400">{field.help}</p>}
			</div>
		);
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{store ? m.VAULT_STORE_EDIT : m.VAULT_STORE_ADD}</DialogTitle>
					<DialogDescription>{m.VAULT_STORE_DIALOG_DESCRIPTION}</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-3">
					<div className="flex flex-col gap-1">
						<Label className="text-xs">{m.VAULT_STORE_PROVIDER}</Label>
						<Select value={provider} onValueChange={(v) => setProvider(v as Provider)} disabled={!!store}>
							<SelectTrigger className="h-8 text-xs">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{(Object.keys(PROVIDER_LABELS) as Provider[]).map((p) => (
									<SelectItem key={p} value={p}>
										{PROVIDER_LABELS[p]}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
					<div className="flex flex-col gap-1">
						<Label htmlFor="store-name" className="text-xs">{m.VAULT_STORE_NAME} *</Label>
						<Input id="store-name" className="h-8 text-xs" value={name} onChange={(e) => setName(e.target.value)} placeholder="Production secrets" />
					</div>
					{SETTINGS[provider].map((field) => renderField(field, "settings"))}
					<div className="mt-1 border-t border-stone-200 pt-3 dark:border-stone-800">
						<p className="mb-2 text-xs font-medium">{m.VAULT_STORE_CREDENTIALS}</p>
						<p className="mb-2 text-xs text-stone-500 dark:text-stone-400">{CREDENTIAL_HELP[provider]}</p>
						<div className="flex flex-col gap-3">{CREDENTIALS[provider].map((field) => renderField(field, "credentials"))}</div>
					</div>
					<div className="flex flex-col gap-1">
						<Label htmlFor="store-cache" className="text-xs">{m.VAULT_STORE_CACHE}</Label>
						<Input id="store-cache" className="h-8 w-32 text-xs" type="number" min={0} max={300} placeholder="60" value={cacheSeconds} onChange={(e) => setCacheSeconds(e.target.value)} />
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.VAULT_STORE_CACHE_HELP}</p>
					</div>
					{store && (
						<div className="flex flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800">
							<Label htmlFor="store-test" className="text-xs">{m.VAULT_STORE_TEST}</Label>
							<div className="flex gap-2">
								<Input id="store-test" className="h-8 text-xs" placeholder={m.VAULT_STORE_TEST_PLACEHOLDER} value={testName} onChange={(e) => setTestName(e.target.value)} />
								<Button size="sm" variant="outline" className="h-8" disabled={!testName.trim() || test.isLoading} onClick={runTest}>
									{m.VAULT_STORE_TEST_RUN}
								</Button>
							</div>
							{testResult && (
								<p className={`flex items-center gap-1 text-xs ${testResult.ok ? "text-emerald-600" : "text-red-600"}`}>
									{testResult.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
									{testResult.ok ? `${m.VAULT_STORE_TEST_OK} (${testResult.latencyMs} ms)` : testResult.message}
								</p>
							)}
						</div>
					)}
					<div className="flex justify-end gap-2">
						<Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
							{m.CANCEL}
						</Button>
						<Button size="sm" disabled={!name.trim() || save.isLoading} onClick={submit}>
							{m.SAVE}
						</Button>
					</div>
				</div>
			</DialogContent>
		</Dialog>
	);
}

export function useExternalStores() {
	const stores = useFetchWrapper<ExternalStore[]>();
	const load = useCallback(() => {
		stores.fireRequest({ requestType: "GET", url: "/api/vault/stores", responseDataKey: "data" });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	return { stores: Array.isArray(stores.data) ? stores.data : [], load, isLoading: stores.isLoading };
}

export default function ExternalStores({ onChanged }: { onChanged?: () => void }) {
	const m = getMessage();
	const { stores, load } = useExternalStores();
	const remove = useFetchWrapper();
	const [editing, setEditing] = useState<ExternalStore | null>(null);
	const [dialogOpen, setDialogOpen] = useState(false);

	const refresh = () => {
		load();
		onChanged?.();
	};

	return (
		<Sheet onOpenChange={(open) => open && load()}>
			<SheetTrigger asChild>
				<Button variant="outline" className="h-8 gap-2 px-3">
					<Server className="h-4 w-4" />
					{m.VAULT_STORES_BUTTON}
				</Button>
			</SheetTrigger>
			<SheetContent className="w-full overflow-y-auto sm:max-w-lg">
				<SheetHeader>
					<SheetTitle>{m.VAULT_STORES_TITLE}</SheetTitle>
					<SheetDescription>{m.VAULT_STORES_DESCRIPTION}</SheetDescription>
				</SheetHeader>
				<div className="mt-4 flex flex-col gap-2">
					{stores.length === 0 && <p className="text-sm text-stone-500 dark:text-stone-400">{m.VAULT_STORES_EMPTY}</p>}
					{stores.map((store) => (
						<div key={store.id} className="flex items-center justify-between rounded-md border border-stone-200 px-3 py-2 dark:border-stone-800">
							<button
								type="button"
								className="flex flex-col items-start text-left"
								onClick={() => {
									setEditing(store);
									setDialogOpen(true);
								}}
							>
								<span className="text-sm font-medium">{store.name}</span>
								<span className="text-xs text-stone-500 dark:text-stone-400">
									{PROVIDER_LABELS[store.provider]} ·{" "}
									{store.credentialFields.length ? m.VAULT_STORE_AUTH_CREDENTIALS : m.VAULT_STORE_AUTH_IDENTITY}
								</span>
							</button>
							<Button
								variant="ghost"
								size="sm"
								aria-label={m.DELETE}
								onClick={() =>
									remove.fireRequest({
										requestType: "DELETE",
										url: `/api/vault/stores/${store.id}`,
										successCb: () => {
											toast.success(m.VAULT_STORE_DELETED, { id: "vault-stores" });
											refresh();
										},
										failureCb: (err?: string) => toast.error(err || m.VAULT_STORE_SAVE_FAILED, { id: "vault-stores" }),
									})
								}
							>
								<Trash2 className="h-4 w-4" />
							</Button>
						</div>
					))}
					<Button
						variant="secondary"
						className="mt-2 gap-2"
						onClick={() => {
							setEditing(null);
							setDialogOpen(true);
						}}
					>
						<Plus className="h-4 w-4" />
						{m.VAULT_STORE_ADD}
					</Button>
				</div>
				<StoreDialog open={dialogOpen} onOpenChange={setDialogOpen} store={editing} onSaved={refresh} />
			</SheetContent>
		</Sheet>
	);
}

export function ExternalSourceBadge({ storeName }: { storeName?: string }) {
	return (
		<Badge variant="outline" className="gap-1 text-xs font-normal">
			<Server className="h-3 w-3" />
			{storeName || getMessage().VAULT_SOURCE_EXTERNAL}
		</Badge>
	);
}
