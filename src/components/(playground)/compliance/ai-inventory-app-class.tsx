"use client";

/**
 * SHIELD: AI inside installed apps — a reviewer's classification of an
 * application in this environment (AI tool, AI built in, or not AI), which
 * overrides the AI catalogue here only. The server checks the permission
 * (inventory.manage) and records the change in the audit log.
 */

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Panel } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import { AI_APP_CLASSES, type AiAppClass } from "@/lib/platform/collector/ai-catalog";
import type { InventoryAsset } from "@/lib/platform/governance/inventory/types";
import { getRequestHeaders } from "@/utils/api";

type Override = { kind: "app" | "installed_app"; name: string; class: AiAppClass; vendor: string; catalogClass: AiAppClass | null; decidedAt: string | null };

async function send(method: "POST" | "DELETE", body: unknown): Promise<Override[]> {
	const response = await fetch("/api/governance/inventory/app-class", {
		method,
		headers: { ...getRequestHeaders(), "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
	const json = await response.json().catch(() => ({}));
	if (!response.ok) throw new Error(typeof json?.err === "string" ? json.err : getMessage().OPERATION_FAILED);
	return json?.data?.overrides ?? [];
}

/** On an installed app's page: its class, where it came from, and (for a reviewer) the control to change it. */
export function AppClassControl({ asset, canManage, onChanged }: { asset: InventoryAsset; canManage: boolean; onChanged: () => void }) {
	const m = getMessage();
	const identifiers = asset.appIdentifiers ?? [];
	const current: AiAppClass = asset.aiClass ?? "ai_tool";
	const [value, setValue] = useState<AiAppClass>(current);
	const [busy, setBusy] = useState(false);
	useEffect(() => setValue(current), [current]);
	if (!identifiers.length) return null;
	const admin = asset.aiClassSource === "admin";

	const run = async (method: "POST" | "DELETE") => {
		setBusy(true);
		try {
			await send(method, method === "POST" ? { identifiers, class: value } : { identifiers });
			toast.success(method === "POST" ? m.INVENTORY_APP_CLASS_SAVED : m.INVENTORY_APP_CLASS_CLEARED);
			onChanged();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.OPERATION_FAILED);
		} finally {
			setBusy(false);
		}
	};

	return (
		<Panel title={m.INVENTORY_APP_CLASS_TITLE}>
			<p className="mb-3 text-sm text-stone-700 dark:text-stone-300">
				{m.INVENTORY_APP_CLASS_NOW(m.INVENTORY_APP_CLASS_OPTION_LABELS[current], m.INVENTORY_APP_CLASS_SOURCE_LABELS[asset.aiClassSource ?? "catalog"])}
			</p>
			{canManage ? (
				<div className="flex flex-wrap items-center gap-2">
					<Select value={value} onValueChange={(v) => setValue(v as AiAppClass)} disabled={busy}>
						<SelectTrigger className="h-8 w-[180px] text-xs" aria-label={m.INVENTORY_APP_CLASS_TITLE}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{AI_APP_CLASSES.map((c) => (
								<SelectItem key={c} value={c}>
									{m.INVENTORY_APP_CLASS_OPTION_LABELS[c]}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Button size="sm" disabled={busy || (value === current && admin)} onClick={() => run("POST")}>
						{m.INVENTORY_APP_CLASS_SAVE}
					</Button>
					{admin ? (
						<Button size="sm" variant="outline" disabled={busy} onClick={() => run("DELETE")}>
							{m.INVENTORY_APP_CLASS_RESET}
						</Button>
					) : null}
				</div>
			) : (
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_APP_CLASS_NEEDS_MANAGE}</p>
			)}
			<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_APP_CLASS_NOTE}</p>
		</Panel>
	);
}

/** On the inventory page: every classification set in this environment, including apps made "not AI" (no longer listed). */
export function AppClassOverrides() {
	const m = getMessage();
	const [rows, setRows] = useState<Override[] | null>(null);
	const [failed, setFailed] = useState(false);
	const [busy, setBusy] = useState("");

	const load = useCallback(async () => {
		try {
			const response = await fetch("/api/governance/inventory/app-class", { headers: getRequestHeaders() });
			const json = await response.json().catch(() => ({}));
			if (!response.ok) throw new Error();
			setRows(json?.data?.overrides ?? []);
			setFailed(false);
		} catch {
			setFailed(true);
		}
	}, []);
	useEffect(() => {
		load();
	}, [load]);

	if (failed) return <p className="text-xs text-amber-700 dark:text-amber-400">{m.INVENTORY_APP_CLASS_LIST_FAILED}</p>;
	if (!rows?.length) return null;

	const reset = async (row: Override) => {
		setBusy(`${row.kind}:${row.name}`);
		try {
			setRows(await send("DELETE", row.kind === "installed_app" ? { identifiers: [row.name] } : { name: row.name }));
			toast.success(m.INVENTORY_APP_CLASS_CLEARED);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.OPERATION_FAILED);
		} finally {
			setBusy("");
		}
	};

	return (
		<details className="rounded-lg border border-stone-200 bg-white p-3 text-sm dark:border-stone-800 dark:bg-stone-900">
			<summary className="cursor-pointer text-stone-700 dark:text-stone-300">{m.INVENTORY_APP_CLASS_LIST_TITLE(rows.length)}</summary>
			<table className="mt-2 w-full text-left text-xs">
				<thead className="text-stone-500 dark:text-stone-400">
					<tr className="border-b border-stone-200 dark:border-stone-800">
						<th className="py-1.5 pr-3 font-medium">{m.INVENTORY_APP_CLASS_COL_APP}</th>
						<th className="py-1.5 pr-3 font-medium">{m.INVENTORY_APP_CLASS_COL_CLASS}</th>
						<th className="py-1.5 pr-3 font-medium">{m.INVENTORY_APP_CLASS_COL_CATALOG}</th>
						<th className="py-1.5 pr-3" />
					</tr>
				</thead>
				<tbody className="text-stone-800 dark:text-stone-200">
					{rows.map((row) => (
						<tr key={`${row.kind}:${row.name}`} className="border-b border-stone-100 last:border-0 dark:border-stone-800/60">
							<td className="break-all py-1.5 pr-3">{row.name}</td>
							<td className="py-1.5 pr-3">{m.INVENTORY_APP_CLASS_OPTION_LABELS[row.class]}</td>
							<td className="py-1.5 pr-3">{row.catalogClass ? m.INVENTORY_APP_CLASS_OPTION_LABELS[row.catalogClass] : "—"}</td>
							<td className="py-1.5 pr-3 text-right">
								<Button size="sm" variant="outline" className="h-7 text-xs" disabled={!!busy} onClick={() => reset(row)}>
									{m.INVENTORY_APP_CLASS_RESET}
								</Button>
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</details>
	);
}
