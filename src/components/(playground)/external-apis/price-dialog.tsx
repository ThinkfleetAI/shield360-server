"use client";

// SHIELD: external APIs — set or remove the price of one host for the
// project: per call or per 1,000 calls, in US dollars. The server checks the
// caller may change prices; this only offers it.

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { PRICE_UNITS, type PriceUnit } from "@/lib/external-apis/shared";
import { unitLabel } from "@/lib/external-apis/format";

export type PriceTarget = { host: string; kind: "ai" | "api"; price?: number; unit?: PriceUnit; note?: string };

const PRICES_URL = "/api/telemetry/external-apis/prices";

async function send(url: string, init: RequestInit): Promise<void> {
	const res = await fetch(url, init);
	const json = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(typeof json?.err === "string" ? json.err : getMessage().EXTERNAL_API_PRICE_FAILED);
}

export default function PriceDialog({ target, onClose, onSaved }: { target: PriceTarget | null; onClose: () => void; onSaved: () => void }) {
	const m = getMessage();
	const [price, setPrice] = useState("");
	const [unit, setUnit] = useState<PriceUnit>("call");
	const [note, setNote] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		setPrice(target?.price != null ? String(target.price) : "");
		setUnit(target?.unit ?? "call");
		setNote(target?.note ?? "");
		setError(null);
	}, [target]);

	const run = async (work: () => Promise<void>) => {
		setBusy(true);
		setError(null);
		try {
			await work();
			onSaved();
		} catch (err) {
			setError(err instanceof Error ? err.message : m.EXTERNAL_API_PRICE_FAILED);
		} finally {
			setBusy(false);
		}
	};

	const save = () =>
		run(() =>
			send(PRICES_URL, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ host: target!.host, price: price.trim() === "" ? Number.NaN : Number(price), unit, note }),
			})
		);
	const clear = () => run(() => send(`${PRICES_URL}?host=${encodeURIComponent(target!.host)}`, { method: "DELETE" }));

	return (
		<Dialog open={!!target} onOpenChange={(open) => (!open && !busy ? onClose() : undefined)}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>{target ? m.EXTERNAL_API_PRICE_TITLE(target.host) : ""}</DialogTitle>
					<DialogDescription>{m.EXTERNAL_API_PRICE_HINT}</DialogDescription>
				</DialogHeader>
				{target?.kind === "ai" ? <p className="text-xs text-amber-700 dark:text-amber-300">{m.EXTERNAL_API_PRICE_AI_HINT}</p> : null}
				<form
					className="flex flex-col gap-3"
					onSubmit={(e) => {
						e.preventDefault();
						void save();
					}}
				>
					<div className="flex items-end gap-2">
						<label className="flex flex-1 flex-col gap-1 text-xs font-medium text-stone-700 dark:text-stone-300">
							{m.EXTERNAL_API_PRICE_AMOUNT}
							<Input type="number" inputMode="decimal" min={0} step="any" value={price} onChange={(e) => setPrice(e.target.value)} className="h-8 text-sm" required />
						</label>
						<label className="flex flex-col gap-1 text-xs font-medium text-stone-700 dark:text-stone-300">
							{m.EXTERNAL_API_PRICE_UNIT}
							<select
								value={unit}
								onChange={(e) => setUnit(e.target.value as PriceUnit)}
								className="h-8 rounded-md border border-stone-200 bg-white px-2 text-sm text-stone-900 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-100"
							>
								{PRICE_UNITS.map((u) => (
									<option key={u} value={u}>
										{unitLabel(u)}
									</option>
								))}
							</select>
						</label>
					</div>
					<label className="flex flex-col gap-1 text-xs font-medium text-stone-700 dark:text-stone-300">
						{m.EXTERNAL_API_PRICE_NOTE}
						<Input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} className="h-8 text-sm" />
					</label>
					{error ? (
						<p role="alert" className="text-xs text-rose-600 dark:text-rose-400">
							{error}
						</p>
					) : null}
					<DialogFooter className="gap-2">
						{target?.price != null ? (
							<Button type="button" variant="outline" disabled={busy} onClick={() => void clear()}>
								{m.EXTERNAL_API_PRICE_CLEAR}
							</Button>
						) : null}
						<Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
							{m.EXTERNAL_API_PRICE_CANCEL}
						</Button>
						<Button type="submit" disabled={busy}>
							{m.EXTERNAL_API_PRICE_SAVE}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
