"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { Chip, MUTED, SELECT_CLASSES, callGateway } from "@/components/(playground)/data-gateway/shared";
import type { ExhibitD as Grid } from "@/lib/platform/datasets/naic";

// SHIELD: NAIC Exhibit D — the grid for one line of business: the 25 data
// element rows, filled from the data elements recorded on the environment's
// datasets, the AI systems relying on the data, and the exports.
// Presentation only: the route reads the caller's environment.

type View = Grid & { canExport: boolean };

export default function ExhibitD() {
	const m = getMessage();
	const [line, setLine] = useState("");
	const [grid, setGrid] = useState<View | null>(null);
	const [loading, setLoading] = useState(true);
	const [failed, setFailed] = useState<string | null>(null);
	const query = line ? `line=${encodeURIComponent(line)}` : "";

	const load = useCallback(async () => {
		setLoading(true);
		setFailed(null);
		try {
			setGrid(await callGateway<View>(`/api/data-gateway/datasets/exhibit-d${query ? `?${query}` : ""}`));
		} catch (e) {
			setFailed((e as Error).message || m.NAIC_EXHIBIT_D_FAILED);
		} finally {
			setLoading(false);
		}
	}, [query, m.NAIC_EXHIBIT_D_FAILED]);

	useEffect(() => {
		load();
	}, [load]);

	const used = grid?.rows.filter((r) => r.used).length ?? 0;
	const lines = grid?.linesOfBusiness ?? [];

	return (
		<div className="flex flex-col gap-3">
			<p className={MUTED}>{m.NAIC_EXHIBIT_D_HINT}</p>
			<div className="flex flex-wrap items-end justify-between gap-2">
				<label className="flex min-w-48 flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.NAIC_EXHIBIT_D_LINE}
					<select className={SELECT_CLASSES} value={line} onChange={(e) => setLine(e.target.value)}>
						<option value="">{m.NAIC_EXHIBIT_D_ALL_LINES}</option>
						{lines.map((l) => (
							<option key={l} value={l}>
								{l}
							</option>
						))}
						{line && !lines.includes(line) && <option value={line}>{line}</option>}
					</select>
				</label>
				{grid?.canExport && (
					<div className="flex gap-1">
						<Button size="sm" variant="outline" asChild>
							<a href={`/api/data-gateway/datasets/exhibit-d/export?format=csv${query ? `&${query}` : ""}`} download>
								{m.NAIC_EXHIBIT_D_EXPORT_CSV}
							</a>
						</Button>
						<Button size="sm" variant="outline" asChild>
							<a href={`/api/data-gateway/datasets/exhibit-d/export?format=json${query ? `&${query}` : ""}`} download>
								{m.NAIC_EXHIBIT_D_EXPORT_JSON}
							</a>
						</Button>
					</div>
				)}
			</div>
			{failed ? (
				<div className="flex items-center gap-3 rounded-md border border-red-200 p-4 text-sm text-red-700 dark:border-red-900 dark:text-red-300">
					{failed}
					<Button size="sm" variant="outline" onClick={load}>
						{m.DATA_GATEWAY_RETRY}
					</Button>
				</div>
			) : loading && !grid ? (
				<p className={MUTED}>{m.NAIC_EXHIBIT_D_LOADING}</p>
			) : grid ? (
				<>
					{!used && (
						<p className="rounded-md border border-dashed border-stone-200 p-4 text-center text-sm text-stone-500 dark:border-stone-800 dark:text-stone-400">{m.NAIC_EXHIBIT_D_EMPTY}</p>
					)}
					<div className="flex flex-col gap-1">
						<span className="text-xs text-stone-600 dark:text-stone-300">{m.NAIC_EXHIBIT_D_SUMMARY(used, grid.systems.length)}</span>
						<div className="flex flex-wrap items-center gap-1 text-xs text-stone-600 dark:text-stone-300">
							<span>{`${m.NAIC_EXHIBIT_D_SYSTEMS}:`}</span>
							{grid.systems.length ? grid.systems.map((s) => <Chip key={s.key} title={s.key}>{s.name}</Chip>) : <span className={MUTED}>{m.NAIC_EXHIBIT_D_NO_SYSTEMS}</span>}
						</div>
					</div>
					<div className={`overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800 ${loading ? "opacity-60" : ""}`} aria-busy={loading}>
						<table className="w-full text-left text-xs">
							<thead className="bg-stone-50 text-stone-600 dark:bg-stone-900 dark:text-stone-300">
								<tr>
									<th className="px-2 py-1 font-medium">{m.NAIC_EXHIBIT_D_COL_REF}</th>
									<th className="px-2 py-1 font-medium">{m.NAIC_EXHIBIT_D_COL_ELEMENT}</th>
									<th className="px-2 py-1 font-medium">{m.NAIC_EXHIBIT_D_COL_HOW}</th>
									<th className="px-2 py-1 font-medium">{m.NAIC_EXHIBIT_D_COL_INTERNAL}</th>
									<th className="px-2 py-1 font-medium">{m.NAIC_EXHIBIT_D_COL_VENDOR}</th>
									<th className="px-2 py-1 font-medium">{m.NAIC_EXHIBIT_D_COL_DATASETS}</th>
								</tr>
							</thead>
							<tbody>
								{grid.rows.map((r) => (
									<tr key={r.element} className={`border-t border-stone-100 align-top dark:border-stone-800 ${r.used ? "" : "text-stone-400 dark:text-stone-500"}`}>
										<td className="px-2 py-1">{r.ref}</td>
										<td className="max-w-[16rem] px-2 py-1 text-stone-800 dark:text-stone-100">
											{r.label}
											{r.otherLabels.length > 0 && <div className={MUTED}>{r.otherLabels.join("; ")}</div>}
										</td>
										<td className="max-w-[24rem] whitespace-pre-line px-2 py-1 text-stone-700 dark:text-stone-200">{r.howUsed.split(" | ").join("\n")}</td>
										<td className="max-w-48 px-2 py-1 text-stone-700 dark:text-stone-200">{r.internalSources.join("; ")}</td>
										<td className="max-w-48 px-2 py-1 text-stone-700 dark:text-stone-200">{r.vendors.map((v) => v.name).join("; ")}</td>
										<td className="max-w-48 px-2 py-1 text-stone-700 dark:text-stone-200">{r.datasets.map((d) => d.name).join("; ")}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				</>
			) : null}
		</div>
	);
}
