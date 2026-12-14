"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import type { PublicModelKey } from "@/lib/platform/agent-keys/keys";
import { Chip, INPUT, MUTED, ROW, SECTION_CLASSES, SELECT_CLASSES, TABLE, TD, TH, THEAD, callAuthz, list, when } from "./shared";

// SHIELD: agent model keys — the keys this agent calls AI providers with
// through Edge, their limits, and a key shown once at creation. The buttons
// follow what the server says the viewer may do; it checks again.

type KeysView = { keys: PublicModelKey[]; canManage: boolean };

const EMPTY = { name: "", vendors: "", models: "", map: "", budget: "", period: "day", rpm: "", expires: "" };

/** "gpt-4o gpt-4o-mini" lines → { "gpt-4o": "gpt-4o-mini" }; null when a line is not two names. */
export function modelMapFromText(text: string): Record<string, string> | null {
	const out: Record<string, string> = {};
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (!line) continue;
		const parts = line.split(/\s+/);
		if (parts.length !== 2) return null;
		out[parts[0]] = parts[1];
	}
	return out;
}

function NewKey({ agentId, onCreated }: { agentId: string; onCreated: (secret: string) => void }) {
	const m = getMessage();
	const [form, setForm] = useState(EMPTY);
	const [busy, setBusy] = useState(false);
	const set = (k: keyof typeof EMPTY) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

	const create = async () => {
		const modelMap = modelMapFromText(form.map);
		if (!modelMap) {
			toast.error(m.AGENT_MODEL_KEY_MAP_INVALID);
			return;
		}
		setBusy(true);
		try {
			const res = await callAuthz<{ secret: string }>(`/api/agent-authorization/agents/${encodeURIComponent(agentId)}/model-keys`, {
				method: "POST",
				body: JSON.stringify({
					name: form.name,
					vendors: list(form.vendors),
					models: list(form.models),
					modelMap,
					budgetUsd: form.budget.trim() ? Number(form.budget) : null,
					budgetPeriod: form.period,
					requestsPerMinute: form.rpm.trim() ? Number(form.rpm) : null,
					expiresAt: form.expires ? new Date(`${form.expires}T23:59:59`).toISOString() : null,
				}),
			});
			setForm(EMPTY);
			onCreated(res.secret);
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(false);
		}
	};

	const field = (id: keyof typeof EMPTY, label: string, extra: Record<string, unknown> = {}) => (
		<label className="flex flex-col gap-1 text-xs text-stone-700 dark:text-stone-200">
			{label}
			<input id={`mk-${id}`} className={INPUT} value={form[id]} onChange={set(id)} disabled={busy} {...extra} />
		</label>
	);

	return (
		<div className={SECTION_CLASSES}>
			<div className="grid gap-3 sm:grid-cols-3">
				{field("name", m.AGENT_MODEL_KEY_NAME, { maxLength: 100 })}
				<div className="flex flex-col gap-1">
					{field("vendors", m.AGENT_MODEL_KEY_VENDORS, { placeholder: "openai, anthropic" })}
					<p className={MUTED}>{m.AGENT_MODEL_KEY_VENDORS_HINT}</p>
				</div>
				<div className="flex flex-col gap-1">
					{field("models", m.AGENT_MODEL_KEY_MODELS, { placeholder: "gpt-4o-mini, claude-*" })}
					<p className={MUTED}>{m.AGENT_MODEL_KEY_MODELS_HINT}</p>
				</div>
				{field("budget", m.AGENT_MODEL_KEY_BUDGET, { inputMode: "decimal", placeholder: "25" })}
				<label className="flex flex-col gap-1 text-xs text-stone-700 dark:text-stone-200">
					{m.AGENT_MODEL_KEY_PERIOD}
					<select className={SELECT_CLASSES} value={form.period} onChange={set("period")} disabled={busy}>
						{Object.entries(m.AGENT_MODEL_KEY_PERIODS).map(([v, label]) => (
							<option key={v} value={v}>
								{label}
							</option>
						))}
					</select>
				</label>
				{field("rpm", m.AGENT_MODEL_KEY_RATE, { inputMode: "numeric", placeholder: "60" })}
				{field("expires", m.AGENT_MODEL_KEY_EXPIRES, { type: "date" })}
				<label className="flex flex-col gap-1 text-xs text-stone-700 dark:text-stone-200 sm:col-span-2">
					{m.AGENT_MODEL_KEY_MAP}
					<textarea className={`${INPUT} h-16 py-1 font-mono text-xs`} value={form.map} onChange={set("map")} disabled={busy} placeholder="gpt-4o gpt-4o-mini" />
					<span className={MUTED}>{m.AGENT_MODEL_KEY_MAP_HINT}</span>
				</label>
			</div>
			<div className="mt-3 flex justify-end">
				<Button size="sm" onClick={create} disabled={busy || !form.name.trim()}>
					{m.AGENT_MODEL_KEY_CREATE}
				</Button>
			</div>
		</div>
	);
}

export default function ModelKeys({ agentId, readOnly }: { agentId: string; readOnly: boolean }) {
	const m = getMessage();
	const [view, setView] = useState<KeysView | null>(null);
	const [failed, setFailed] = useState<string | null>(null);
	const [secret, setSecret] = useState<string | null>(null);
	const [confirming, setConfirming] = useState<string | null>(null);

	const load = useCallback(async () => {
		setFailed(null);
		try {
			setView(await callAuthz<KeysView>(`/api/agent-authorization/agents/${encodeURIComponent(agentId)}/model-keys`));
		} catch (e) {
			setFailed((e as Error).message);
		}
	}, [agentId]);

	useEffect(() => {
		load();
	}, [load]);

	const revoke = async (k: PublicModelKey) => {
		setConfirming(null);
		try {
			await callAuthz(`/api/agent-authorization/agents/${encodeURIComponent(agentId)}/model-keys/${encodeURIComponent(k.id)}`, { method: "DELETE", body: JSON.stringify({}) });
			toast.success(m.AGENT_MODEL_KEY_REVOKED_DONE);
			load();
		} catch (e) {
			toast.error((e as Error).message);
		}
	};

	const copy = async () => {
		if (!secret) return;
		try {
			await navigator.clipboard.writeText(secret);
			toast.success(m.AGENT_MODEL_KEY_COPIED);
		} catch {
			toast.error(m.OPERATION_FAILED);
		}
	};

	if (failed) {
		return (
			<div role="alert" className="flex items-center gap-3 text-sm text-red-700 dark:text-red-300">
				{failed}
				<Button size="sm" variant="outline" onClick={load}>
					{m.AGENT_AUTHZ_RETRY}
				</Button>
			</div>
		);
	}
	if (!view) return <p className={MUTED}>{m.AGENT_AUTHZ_LOADING}</p>;
	const manage = view.canManage && !readOnly;
	const limits = (k: PublicModelKey) =>
		[
			k.vendors.length ? k.vendors.join(", ") : null,
			k.models.length ? k.models.join(", ") : null,
			k.budgetUsd ? `$${k.budgetUsd}/${m.AGENT_MODEL_KEY_PERIODS[k.budgetPeriod].toLowerCase()}` : null,
			k.requestsPerMinute ? `${k.requestsPerMinute}/min` : null,
			Object.keys(k.modelMap).length ? Object.entries(k.modelMap).map(([a, b]) => `${a}→${b}`).join(", ") : null,
		]
			.filter(Boolean)
			.join(" · ") || "—";

	return (
		<div className="flex flex-col gap-3">
			<p className={`${MUTED} max-w-3xl`}>{m.AGENT_MODEL_KEYS_HINT}</p>
			{secret && (
				<div role="status" className="flex max-w-3xl flex-col gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
					<p className="font-medium">{m.AGENT_MODEL_KEY_SECRET_TITLE}</p>
					<p>{m.AGENT_MODEL_KEY_SECRET_HINT}</p>
					<code className="break-all rounded-sm bg-white px-2 py-1 font-mono text-[11px] text-stone-900 dark:bg-stone-900 dark:text-stone-100">{secret}</code>
					<div className="flex gap-2">
						<Button size="sm" variant="outline" onClick={copy}>
							{m.AGENT_MODEL_KEY_COPY}
						</Button>
						<Button size="sm" variant="ghost" onClick={() => setSecret(null)}>
							{m.AGENT_MODEL_KEY_DONE}
						</Button>
					</div>
				</div>
			)}
			{manage && (
				<DemoReadOnly>
					<NewKey
						agentId={agentId}
						onCreated={(s) => {
							setSecret(s);
							load();
						}}
					/>
				</DemoReadOnly>
			)}
			{view.keys.length === 0 ? (
				<p className={MUTED}>{m.AGENT_MODEL_KEYS_EMPTY}</p>
			) : (
				<div className="overflow-x-auto">
					<table className={TABLE}>
						<thead className={THEAD}>
							<tr>
								<th className={TH}>{m.AGENT_MODEL_KEY_NAME}</th>
								<th className={TH}>{m.AGENT_MODEL_KEY_MODELS}</th>
								<th className={TH}>{m.AGENT_MODEL_KEY_EXPIRES}</th>
								<th className={TH}>{m.AGENT_MODEL_KEY_LAST_USED}</th>
								<th className={TH} />
							</tr>
						</thead>
						<tbody>
							{view.keys.map((k) => (
								<tr key={k.id} className={ROW}>
									<td className={TD}>
										<div className="flex flex-col gap-0.5">
											<span>{k.name}</span>
											<span className={`${MUTED} font-mono`}>{k.label}</span>
											<Chip tone={k.status === "active" ? "ok" : "bad"}>{m.AGENT_MODEL_KEY_STATUS[k.status]}</Chip>
										</div>
									</td>
									<td className={TD}>{limits(k)}</td>
									<td className={TD}>{k.expiresAt ? when(k.expiresAt) : m.AGENT_MODEL_KEY_NEVER}</td>
									<td className={TD}>{when(k.lastUsedAt)}</td>
									<td className={TD}>
										{manage && k.status !== "revoked" && confirming !== k.id && (
											<DemoReadOnly>
												<Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => setConfirming(k.id)}>
													{m.AGENT_MODEL_KEY_REVOKE}
												</Button>
											</DemoReadOnly>
										)}
										{manage && confirming === k.id && (
											<div role="alertdialog" aria-label={m.AGENT_MODEL_KEY_REVOKE_CONFIRM(k.name)} className="flex max-w-xs flex-col gap-2 text-xs text-red-800 dark:text-red-200">
												<span>{m.AGENT_MODEL_KEY_REVOKE_CONFIRM(k.name)}</span>
												<div className="flex gap-2">
													<Button size="sm" variant="destructive" className="h-7 px-2 text-xs" onClick={() => revoke(k)}>
														{m.AGENT_MODEL_KEY_REVOKE}
													</Button>
													<Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setConfirming(null)}>
														{m.CANCEL}
													</Button>
												</div>
											</div>
										)}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</div>
	);
}
