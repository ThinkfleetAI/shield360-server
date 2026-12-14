"use client";

/**
 * SHIELD: Settings → Browser keys: the public keys the Web SDK sends with,
 * for the current environment. Each key names the origins it may send from
 * and the query parameters the ingest keeps. A key can be changed or revoked;
 * every change is audited. Presentation only: the routes check the caller's
 * permission (api_key.read / create / delete) and environment.
 */

import Link from "next/link";
import { useState } from "react";
import { Check, Copy, KeyRound, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { alertsApi, Empty, Failed, Field, Forbidden, Loading, ReadOnlyNote, useAlertsData } from "@/components/(playground)/alerts/parts";
import CodeBlock from "@/components/common/code-block";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import type { BrowserKeyRow, BrowserKeysView } from "@/lib/platform/browser-rum/shared";
import { setupTabLink } from "@/lib/platform/connect/setup-links";
import { formatDateTime } from "@/utils/date";
import { npmSnippet } from "./snippets";

const TONE = "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

type Form = { name: string; origins: string; queryParams: string };

const lines = (text: string) =>
	text
		.split(/[\n,]/)
		.map((v) => v.trim())
		.filter(Boolean);

function CopyKey({ value }: { value: string }) {
	const m = getMessage();
	const [copied, setCopied] = useState(false);
	return (
		<Button
			type="button"
			size="sm"
			variant="ghost"
			aria-label={m.BROWSER_KEY_COPY}
			onClick={async () => {
				try {
					await navigator.clipboard.writeText(value);
					setCopied(true);
					toast.success(m.BROWSER_KEY_COPIED);
					setTimeout(() => setCopied(false), 1500);
				} catch {
					toast.error(m.OPERATION_FAILED);
				}
			}}
		>
			{copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
		</Button>
	);
}

function KeyDialog({ initial, onClose, onSaved }: { initial: BrowserKeyRow | null; onClose: () => void; onSaved: (key: BrowserKeyRow) => void }) {
	const m = getMessage();
	const [form, setForm] = useState<Form>(initial ? { name: initial.name, origins: initial.origins.join("\n"), queryParams: initial.queryParams.join(", ") } : { name: "", origins: "https://", queryParams: "" });
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const set = <K extends keyof Form>(k: K, v: string) => setForm((f) => ({ ...f, [k]: v }));
	const save = async () => {
		setSaving(true);
		setError(null);
		try {
			const body = JSON.stringify({ name: form.name.trim(), origins: lines(form.origins), queryParams: lines(form.queryParams) });
			const key = initial
				? await alertsApi<BrowserKeyRow>(`/api/browser-keys/${encodeURIComponent(initial.id)}`, { method: "PUT", body })
				: await alertsApi<BrowserKeyRow>("/api/browser-keys", { method: "POST", body });
			toast.success(initial ? m.BROWSER_KEY_SAVED : m.BROWSER_KEY_CREATED);
			onSaved(key);
		} catch (err) {
			setError(err instanceof Error ? err.message : m.OPERATION_FAILED);
		} finally {
			setSaving(false);
		}
	};
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{initial ? m.BROWSER_KEY_EDIT : m.BROWSER_KEY_NEW}</DialogTitle>
					<DialogDescription>{m.BROWSER_KEY_FORM_DESCRIPTION}</DialogDescription>
				</DialogHeader>
				<div className="space-y-3">
					<Field label={m.BROWSER_KEY_FIELD_NAME}>
						<Input value={form.name} maxLength={80} onChange={(e) => set("name", e.target.value)} />
					</Field>
					<Field label={m.BROWSER_KEY_FIELD_ORIGINS} help={m.BROWSER_KEY_FIELD_ORIGINS_HELP}>
						<Textarea rows={3} value={form.origins} onChange={(e) => set("origins", e.target.value)} className="font-mono text-xs" />
					</Field>
					<Field label={m.BROWSER_KEY_FIELD_PARAMS} help={m.BROWSER_KEY_FIELD_PARAMS_HELP}>
						<Input value={form.queryParams} onChange={(e) => set("queryParams", e.target.value)} className="font-mono text-xs" />
					</Field>
					{error ? (
						<p role="alert" className="text-sm text-red-700 dark:text-red-400">
							{error}
						</p>
					) : null}
				</div>
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>
						{m.CANCEL}
					</Button>
					<Button onClick={save} disabled={saving || !form.name.trim() || !lines(form.origins).length}>
						{saving ? m.BROWSER_KEY_SAVING : m.BROWSER_KEY_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function RevokeDialog({ keyRow, onClose, onRevoked }: { keyRow: BrowserKeyRow; onClose: () => void; onRevoked: (key: BrowserKeyRow) => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const revoke = async () => {
		setBusy(true);
		try {
			const key = await alertsApi<BrowserKeyRow>(`/api/browser-keys/${encodeURIComponent(keyRow.id)}`, { method: "DELETE" });
			toast.success(m.BROWSER_KEY_REVOKED_TOAST);
			onRevoked(key);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.OPERATION_FAILED);
		} finally {
			setBusy(false);
		}
	};
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>{m.BROWSER_KEY_REVOKE_TITLE(keyRow.name)}</DialogTitle>
					<DialogDescription>{m.BROWSER_KEY_REVOKE_BODY}</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>
						{m.CANCEL}
					</Button>
					<Button variant="destructive" onClick={revoke} disabled={busy}>
						{m.BROWSER_KEY_REVOKE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export default function BrowserKeys() {
	const m = getMessage();
	const [load, reload, update] = useAlertsData<BrowserKeysView>("/api/browser-keys");
	const [dialog, setDialog] = useState<BrowserKeyRow | "new" | null>(null);
	const [revoking, setRevoking] = useState<BrowserKeyRow | null>(null);
	const [created, setCreated] = useState<BrowserKeyRow | null>(null);
	const canManage = load.state === "ready" && load.data.canManage;
	const endpoint = typeof window !== "undefined" ? window.location.origin : "https://app.shield360.ai";
	const replace = (key: BrowserKeyRow) => update((v) => ({ ...v, keys: v.keys.some((k) => k.id === key.id) ? v.keys.map((k) => (k.id === key.id ? key : k)) : [...v.keys, key] }));

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.SIDEBAR_SETTINGS}
				title={m.BROWSER_KEYS_TITLE}
				description={m.BROWSER_KEYS_DESCRIPTION}
				icon={<KeyRound className="h-4 w-4" />}
				tone={TONE}
				actions={
					canManage ? (
						<Button size="sm" onClick={() => setDialog("new")}>
							<Plus className="mr-1 h-4 w-4" aria-hidden />
							{m.BROWSER_KEY_NEW}
						</Button>
					) : null
				}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<p className="text-xs text-stone-600 dark:text-stone-400">
					{m.BROWSER_KEYS_PUBLIC_NOTE}{" "}
					<Link className="font-medium text-primary hover:underline" href={setupTabLink("browser")}>
						{m.BROWSER_EMPTY_SETUP}
					</Link>
				</p>
				{load.state === "loading" ? <Loading /> : null}
				{load.state === "forbidden" ? <Forbidden message={load.message} /> : null}
				{load.state === "error" ? <Failed message={load.message} onRetry={reload} /> : null}
				{load.state === "ready" ? (
					<>
						{!canManage ? <ReadOnlyNote /> : null}
						{created ? (
							<div className="space-y-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-900 dark:bg-emerald-950/40">
								<p className="text-sm font-medium text-emerald-900 dark:text-emerald-200">{m.BROWSER_KEY_CREATED_NEXT}</p>
								<CodeBlock className="text-xs" code={npmSnippet(created.publicKey, endpoint)} language="typescript" />
								<Button size="sm" variant="outline" onClick={() => setCreated(null)}>
									{m.BROWSER_KEY_DISMISS}
								</Button>
							</div>
						) : null}
						{!load.data.keys.length ? (
							<Empty
								action={
									canManage ? (
										<Button size="sm" onClick={() => setDialog("new")}>
											{m.BROWSER_KEY_NEW}
										</Button>
									) : undefined
								}
							>
								{m.BROWSER_KEYS_EMPTY}
							</Empty>
						) : (
							<div className="overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
								<table className="w-full text-left text-sm">
									<thead className="border-b border-stone-200 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
										<tr>
											<th className="px-3 py-2 font-medium">{m.BROWSER_KEY_COL_NAME}</th>
											<th className="px-3 py-2 font-medium">{m.BROWSER_KEY_COL_KEY}</th>
											<th className="px-3 py-2 font-medium">{m.BROWSER_KEY_COL_ORIGINS}</th>
											<th className="px-3 py-2 font-medium">{m.BROWSER_KEY_COL_PARAMS}</th>
											<th className="px-3 py-2 font-medium">{m.BROWSER_KEY_COL_USED}</th>
											<th className="px-3 py-2 font-medium">
												<span className="sr-only">{m.BROWSER_KEY_COL_ACTIONS}</span>
											</th>
										</tr>
									</thead>
									<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
										{load.data.keys.map((k) => (
											<tr key={k.id} className={k.revokedAt ? "opacity-60" : undefined}>
												<td className="px-3 py-2 align-top">
													<p className="font-medium text-stone-900 dark:text-stone-100">{k.name}</p>
													<p className="text-xs text-stone-500 dark:text-stone-400">{k.revokedAt ? m.BROWSER_KEY_REVOKED_ON(formatDateTime(k.revokedAt)) : m.BROWSER_KEY_ACTIVE}</p>
												</td>
												<td className="px-3 py-2 align-top">
													<span className="flex items-center gap-1">
														<code className="max-w-48 truncate font-mono text-xs text-stone-700 dark:text-stone-300" title={k.publicKey}>
															{k.publicKey}
														</code>
														{!k.revokedAt ? <CopyKey value={k.publicKey} /> : null}
													</span>
												</td>
												<td className="px-3 py-2 align-top font-mono text-xs text-stone-700 dark:text-stone-300">
													{k.origins.map((o) => (
														<span key={o} className="block">
															{o}
														</span>
													))}
												</td>
												<td className="px-3 py-2 align-top font-mono text-xs text-stone-700 dark:text-stone-300">{k.queryParams.length ? k.queryParams.join(", ") : m.BROWSER_KEY_NO_PARAMS}</td>
												<td className="whitespace-nowrap px-3 py-2 align-top text-xs text-stone-500 dark:text-stone-400">{k.lastUsedAt ? formatDateTime(k.lastUsedAt) : m.BROWSER_KEY_NEVER_USED}</td>
												<td className="px-3 py-2 align-top">
													{canManage && !k.revokedAt ? (
														<span className="flex justify-end gap-1">
															<Button size="sm" variant="ghost" aria-label={m.BROWSER_KEY_EDIT} onClick={() => setDialog(k)}>
																<Pencil className="h-4 w-4" aria-hidden />
															</Button>
															<Button size="sm" variant="ghost" aria-label={m.BROWSER_KEY_REVOKE} onClick={() => setRevoking(k)}>
																<Trash2 className="h-4 w-4" aria-hidden />
															</Button>
														</span>
													) : null}
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)}
					</>
				) : null}
			</section>
			{dialog ? (
				<KeyDialog
					initial={dialog === "new" ? null : dialog}
					onClose={() => setDialog(null)}
					onSaved={(key) => {
						if (dialog === "new") setCreated(key);
						setDialog(null);
						replace(key);
					}}
				/>
			) : null}
			{revoking ? (
				<RevokeDialog
					keyRow={revoking}
					onClose={() => setRevoking(null)}
					onRevoked={(key) => {
						setRevoking(null);
						replace(key);
					}}
				/>
			) : null}
		</div>
	);
}
