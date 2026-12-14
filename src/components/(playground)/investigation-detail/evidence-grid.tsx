"use client";

/**
 * SHIELD: investigation detail pages — the Evidence tab: the raw events
 * behind a record in a grid the analyst can search, choose columns for,
 * make denser and export as CSV. Each row opens its own record (a trace,
 * logs, a security event, an alert, a case). The export holds only the
 * rows on screen and is not offered to a provider's staff, who may not
 * take data out of the screens.
 */

import Link from "next/link";
import { useMemo, useState } from "react";
import { ArrowUpRight, Columns3, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { defaultColumns, evidenceCsv, searchEvidence, type EvidenceSet, type EvidenceValue } from "@/lib/investigation/evidence";
import { cn } from "@/lib/utils";
import { DualTime, LINK, MUTED, SECTION } from "./parts";

export type EvidenceGridProps = {
	evidence: EvidenceSet;
	/** Offer the CSV export (never to a provider's staff). */
	allowExport: boolean;
	/** The downloaded file's name, without the extension. */
	fileName: string;
};

function Cell({ value, time, mono }: { value: EvidenceValue; time?: boolean; mono?: boolean }) {
	if (value === null || value === undefined || value === "") return <span className="text-stone-400 dark:text-stone-500">—</span>;
	if (time && typeof value === "string") return <DualTime iso={value} compact />;
	return <span className={cn("break-all", mono && "font-mono text-xs")}>{String(value)}</span>;
}

export default function EvidenceGrid({ evidence, allowExport, fileName }: EvidenceGridProps) {
	const m = getMessage();
	const [q, setQ] = useState("");
	const [visible, setVisible] = useState<string[]>(() => defaultColumns(evidence.columns));
	const [dense, setDense] = useState(false);
	const columns = useMemo(() => evidence.columns.filter((c) => visible.includes(c.key)), [evidence.columns, visible]);
	const rows = useMemo(() => searchEvidence(evidence.rows, q), [evidence.rows, q]);
	const toggle = (key: string) => setVisible((list) => (list.includes(key) ? list.filter((k) => k !== key) : evidence.columns.map((c) => c.key).filter((k) => k === key || list.includes(k))));

	const exportCsv = () => {
		const csv = evidenceCsv(columns, rows, m.INVT_EVIDENCE_LINK, typeof window === "undefined" ? "" : window.location.origin);
		const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
		const a = document.createElement("a");
		a.href = url;
		a.download = `${fileName.replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 80) || "evidence"}.csv`;
		a.click();
		URL.revokeObjectURL(url);
	};

	return (
		<div className={SECTION} data-testid="investigation-evidence">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<Input className="h-8 w-64 text-xs" placeholder={m.INVT_SEARCH} aria-label={m.INVT_EVIDENCE_SEARCH} value={q} onChange={(e) => setQ(e.target.value)} />
				<div className="flex flex-wrap items-center gap-2">
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button size="sm" variant="outline" className="h-8 gap-1 text-xs" disabled={!evidence.columns.length}>
								<Columns3 className="h-3.5 w-3.5" aria-hidden />
								{m.INVT_EVIDENCE_COLUMNS_PICKER}
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end" className="max-h-80 overflow-y-auto">
							<DropdownMenuLabel>{m.INVT_EVIDENCE_COLUMNS_PICKER}</DropdownMenuLabel>
							<DropdownMenuSeparator />
							{evidence.columns.map((c) => (
								<DropdownMenuCheckboxItem key={c.key} checked={visible.includes(c.key)} onCheckedChange={() => toggle(c.key)} onSelect={(e) => e.preventDefault()}>
									{c.label}
								</DropdownMenuCheckboxItem>
							))}
						</DropdownMenuContent>
					</DropdownMenu>
					<Button size="sm" variant="outline" className="h-8 text-xs" aria-pressed={dense} onClick={() => setDense((d) => !d)}>
						{dense ? m.INVT_EVIDENCE_COMFORTABLE : m.INVT_EVIDENCE_COMPACT}
					</Button>
					{allowExport ? (
						<Button size="sm" variant="outline" className="h-8 gap-1 text-xs" disabled={!rows.length} onClick={exportCsv}>
							<Download className="h-3.5 w-3.5" aria-hidden />
							{m.INVT_EVIDENCE_EXPORT}
						</Button>
					) : null}
				</div>
			</div>
			{evidence.note ? <p className={MUTED}>{evidence.note}</p> : null}
			{evidence.rows.length === 0 ? (
				<p className={MUTED}>{m.INVT_EVIDENCE_EMPTY}</p>
			) : rows.length === 0 ? (
				<p className={MUTED}>{m.INVT_EVIDENCE_NO_MATCH}</p>
			) : (
				<div className="overflow-x-auto">
					<table className="w-full min-w-[40rem] border-collapse text-left text-sm">
						<thead>
							<tr className="border-b border-stone-200 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
								{columns.map((c) => (
									<th key={c.key} scope="col" className={cn("font-medium", dense ? "px-2 py-1" : "px-3 py-2")}>
										{c.label}
									</th>
								))}
								<th scope="col" className={cn("font-medium", dense ? "px-2 py-1" : "px-3 py-2")}>
									<span className="sr-only">{m.INVT_EVIDENCE_LINK}</span>
								</th>
							</tr>
						</thead>
						<tbody>
							{rows.map((row) => (
								<tr key={row.id} className="border-b border-stone-100 align-top text-stone-800 last:border-0 dark:border-stone-800 dark:text-stone-200" data-testid="investigation-evidence-row">
									{columns.map((c) => (
										<td key={c.key} className={cn(dense ? "px-2 py-1 text-xs" : "px-3 py-2")}>
											<Cell value={row.values[c.key] ?? null} time={c.time} mono={c.mono} />
										</td>
									))}
									<td className={cn("whitespace-nowrap", dense ? "px-2 py-1 text-xs" : "px-3 py-2")}>
										{row.href ? (
											<Link href={row.href} className={`${LINK} inline-flex items-center gap-1 text-xs`}>
												{row.hrefLabel || m.INVT_EVIDENCE_OPEN_SOURCE}
												<ArrowUpRight className="h-3 w-3" aria-hidden />
											</Link>
										) : null}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
			<p className={MUTED}>{evidence.truncated ? m.INVT_EVIDENCE_TRUNCATED(rows.length) : m.INVT_EVIDENCE_COUNT(rows.length, evidence.rows.length)}</p>
		</div>
	);
}
