"use client";

import { useMemo, useState } from "react";
import getMessage from "@/constants/messages";
import DetailSheet, { useDetailRead } from "../detail-sheet";

// SHIELD: workspace detail drawers — the price table (managed on Finance's
// Costs page) read in Engineering, where Openground and evaluations spend on
// models: a read-only list from the same route the Costs page reads
// (pricing:read, Engineering's module).

type PricedModel = {
	id: string;
	provider: string;
	displayName?: string;
	inputPricePerMToken?: number | string | null;
	outputPricePerMToken?: number | string | null;
	cacheReadPricePerMToken?: number | string | null;
};

const price = (value: number | string | null | undefined) => {
	const n = Number(value);
	return value === null || value === undefined || value === "" || !Number.isFinite(n) ? "—" : `$${n.toLocaleString("en-US", { maximumFractionDigits: 4 })}`;
};

export function ModelPricesSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
	const m = getMessage();
	const [read, retry] = useDetailRead<Record<string, PricedModel[]>>(open ? "/api/openground/models" : null, { unwrap: false });
	const [query, setQuery] = useState("");
	const rows = useMemo(() => {
		if (read.state !== "ready" || !read.data || typeof read.data !== "object") return [];
		const all = Object.values(read.data).flatMap((list) => (Array.isArray(list) ? list : []));
		const q = query.trim().toLowerCase();
		return q ? all.filter((row) => `${row.provider} ${row.id} ${row.displayName || ""}`.toLowerCase().includes(q)) : all;
	}, [read, query]);
	return (
		<DetailSheet open={open} onOpenChange={onOpenChange} title={m.WORKSPACE_DETAIL_PRICES_TITLE} description={m.WORKSPACE_DETAIL_PRICES_DESCRIPTION} read={read} onRetry={retry} testId="model-prices-sheet">
			{() => (
				<>
					<label className="flex flex-col gap-1 text-xs text-tertiary">
						{m.WORKSPACE_DETAIL_PRICES_SEARCH}
						<input
							type="search"
							value={query}
							onChange={(event) => setQuery(event.target.value)}
							className="rounded-md border border-stone-200 bg-transparent px-2 py-1.5 text-sm text-text-primary dark:border-stone-800"
						/>
					</label>
					{rows.length ? (
						<table className="w-full text-sm">
							<thead>
								<tr className="text-left text-xs text-tertiary">
									<th className="py-1 pr-2 font-medium">{m.WORKSPACE_DETAIL_PRICES_MODEL}</th>
									<th className="py-1 pr-2 text-right font-medium">{m.WORKSPACE_DETAIL_PRICES_INPUT}</th>
									<th className="py-1 pr-2 text-right font-medium">{m.WORKSPACE_DETAIL_PRICES_OUTPUT}</th>
									<th className="py-1 text-right font-medium">{m.WORKSPACE_DETAIL_PRICES_CACHE}</th>
								</tr>
							</thead>
							<tbody>
								{rows.slice(0, 200).map((row) => (
									<tr key={`${row.provider}:${row.id}`} className="border-t border-stone-100 dark:border-stone-800">
										<td className="py-1 pr-2">
											<span className="block font-mono text-xs text-text-primary">{row.displayName || row.id}</span>
											<span className="block text-xs text-tertiary">{row.provider}</span>
										</td>
										<td className="py-1 pr-2 text-right tabular-nums">{price(row.inputPricePerMToken)}</td>
										<td className="py-1 pr-2 text-right tabular-nums">{price(row.outputPricePerMToken)}</td>
										<td className="py-1 text-right tabular-nums">{price(row.cacheReadPricePerMToken)}</td>
									</tr>
								))}
							</tbody>
						</table>
					) : (
						<p className="text-sm text-tertiary">{m.WORKSPACE_DETAIL_PRICES_EMPTY}</p>
					)}
				</>
			)}
		</DetailSheet>
	);
}
