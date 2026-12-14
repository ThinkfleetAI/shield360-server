"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useDemoReadOnly } from "@/components/(playground)/demo/demo-read-only";
import { docsPageUrl } from "@/constants/documentation-links";
import getMessage from "@/constants/messages";
import type { SigningKeyRow } from "@/lib/platform/agent-signing/types";
import { Chip, INPUT, MUTED, ROW, SECTION_CLASSES, TABLE, TD, TH, THEAD, callAuthz, when } from "./shared";

// SHIELD: agent request signing — Security → Agent authorization → Request
// signing. The environment's signer name (the host of its public key
// directory), the keys its agents registered, revoking one, and how to sign
// with the SDK and register with Cloudflare. Presentation only: every route
// checks the caller's permission and environment again.

type View = {
	available: boolean;
	domain: string | null;
	signer: { name: string; authority?: string; directoryUrl?: string; signatureAgent?: string; updatedAt: string } | null;
	keys: SigningKeyRow[];
	limits: { directoryKeys: number; activeKeys: number };
	canManage: boolean;
};

const DOCS_PAGE = "latest/shield360/agent-request-signing";

export default function RequestSigning() {
	const m = getMessage();
	const demo = useDemoReadOnly();
	const [view, setView] = useState<View | null>(null);
	const [failed, setFailed] = useState<string | null>(null);
	const [name, setName] = useState("");
	const [busy, setBusy] = useState(false);

	const load = useCallback(async () => {
		setFailed(null);
		try {
			const v = await callAuthz<View>("/api/agent-signing");
			setView(v);
			setName(v.signer?.name ?? "");
		} catch (e) {
			setFailed((e as Error).message || m.AGENT_SIGNING_LOAD_FAILED);
		}
	}, [m.AGENT_SIGNING_LOAD_FAILED]);

	useEffect(() => {
		load();
	}, [load]);

	if (failed) {
		return (
			<div className="flex items-center gap-3 rounded-md border border-red-200 p-3 text-sm text-red-700 dark:border-red-900 dark:text-red-300" role="alert">
				{failed}
				<Button size="sm" variant="outline" onClick={load}>
					{m.AGENT_AUTHZ_RETRY}
				</Button>
			</div>
		);
	}
	if (!view) return <p className={MUTED}>{m.AGENT_AUTHZ_LOADING}</p>;

	const canManage = view.canManage && !demo;
	const renaming = !!view.signer && name.trim().toLowerCase() !== view.signer.name;

	const saveName = async () => {
		if (renaming && !window.confirm(m.AGENT_SIGNING_RENAME_CONFIRM)) return;
		setBusy(true);
		try {
			await callAuthz("/api/agent-signing", { method: "PUT", body: JSON.stringify({ name: name.trim().toLowerCase() }) });
			toast.success(m.AGENT_SIGNING_NAME_SAVED);
			await load();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(false);
		}
	};

	const revoke = async (k: SigningKeyRow) => {
		if (!window.confirm(m.AGENT_SIGNING_REVOKE_CONFIRM(k.label || k.keyId))) return;
		setBusy(true);
		try {
			await callAuthz(`/api/agent-signing/keys/${encodeURIComponent(k.id)}`, { method: "DELETE" });
			toast.success(m.AGENT_SIGNING_REVOKED);
			await load();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="flex flex-col gap-4">
			<p className={MUTED}>
				{m.AGENT_SIGNING_INTRO}{" "}
				<a className="underline" href={docsPageUrl(DOCS_PAGE)} target="_blank" rel="noreferrer">
					{m.AGENT_SIGNING_DOCS}
				</a>
			</p>

			{!view.available && (
				<p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200" role="status">
					{m.AGENT_SIGNING_NOT_AVAILABLE}
				</p>
			)}

			<section className={SECTION_CLASSES}>
				<h3 className="text-sm font-medium">{m.AGENT_SIGNING_SIGNER_TITLE}</h3>
				<p className={MUTED}>{m.AGENT_SIGNING_SIGNER_HINT}</p>
				<div className="flex flex-wrap items-center gap-2">
					<input
						className={`${INPUT} max-w-xs font-mono`}
						aria-label={m.AGENT_SIGNING_NAME_LABEL}
						placeholder={m.AGENT_SIGNING_NAME_PLACEHOLDER}
						value={name}
						disabled={!canManage || busy || !view.available}
						onChange={(e) => setName(e.target.value)}
						maxLength={40}
					/>
					{view.domain && <span className={`${MUTED} font-mono`}>.{view.domain}</span>}
					{canManage && view.available && (
						<Button size="sm" disabled={busy || !name.trim() || name.trim().toLowerCase() === view.signer?.name} onClick={saveName}>
							{view.signer ? m.AGENT_SIGNING_RENAME : m.AGENT_SIGNING_SET_NAME}
						</Button>
					)}
				</div>
				{view.signer?.directoryUrl ? (
					<dl className="grid gap-1 text-xs sm:grid-cols-[max-content_1fr] sm:gap-x-3">
						<dt className={MUTED}>{m.AGENT_SIGNING_DIRECTORY_URL}</dt>
						<dd className="break-all font-mono">{view.signer.directoryUrl}</dd>
					</dl>
				) : (
					<p className={MUTED}>{m.AGENT_SIGNING_NO_NAME}</p>
				)}
			</section>

			<section className={SECTION_CLASSES}>
				<h3 className="text-sm font-medium">{m.AGENT_SIGNING_KEYS_TITLE}</h3>
				<p className={MUTED}>{m.AGENT_SIGNING_KEYS_HINT(view.limits.directoryKeys)}</p>
				{!view.keys.length ? (
					<p className={MUTED}>{m.AGENT_SIGNING_KEYS_EMPTY}</p>
				) : (
					<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
						<table className={TABLE}>
							<thead className={THEAD}>
								<tr>
									<th className={TH}>{m.AGENT_SIGNING_COL_AGENT}</th>
									<th className={TH}>{m.AGENT_SIGNING_COL_KEY}</th>
									<th className={TH}>{m.AGENT_SIGNING_COL_STATUS}</th>
									<th className={TH}>{m.AGENT_SIGNING_COL_LAST_SEEN}</th>
									<th className={TH}>{m.AGENT_SIGNING_COL_SIGNATURE_UNTIL}</th>
									{canManage && <th className={TH} />}
								</tr>
							</thead>
							<tbody>
								{view.keys.map((k) => (
									<tr key={k.id} className={ROW}>
										<td className={TD}>{k.label || <span className={MUTED}>{m.AGENT_AUTHZ_NEVER}</span>}</td>
										<td className={`${TD} font-mono`}>{k.keyId}</td>
										<td className={TD}>
											<Chip tone={k.revokedAt ? "bad" : k.published ? "ok" : "warn"}>
												{k.revokedAt ? m.AGENT_SIGNING_STATUS_REVOKED : k.published ? m.AGENT_SIGNING_STATUS_PUBLISHED : m.AGENT_SIGNING_STATUS_LAPSED}
											</Chip>
										</td>
										<td className={`${TD} whitespace-nowrap`}>{when(k.lastSeenAt)}</td>
										<td className={`${TD} whitespace-nowrap`}>{when(k.signatureExpires)}</td>
										{canManage && (
											<td className={TD}>
												{!k.revokedAt && (
													<Button size="sm" variant="outline" disabled={busy} onClick={() => revoke(k)}>
														{m.AGENT_SIGNING_REVOKE}
													</Button>
												)}
											</td>
										)}
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</section>

			<section className={SECTION_CLASSES}>
				<h3 className="text-sm font-medium">{m.AGENT_SIGNING_CLOUDFLARE_TITLE}</h3>
				<p className={MUTED}>{m.AGENT_SIGNING_CLOUDFLARE_HINT}</p>
			</section>
		</div>
	);
}
