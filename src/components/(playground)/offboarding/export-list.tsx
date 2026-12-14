"use client";

import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";

export type ExportRow = {
	id: string;
	status: string;
	progress: number;
	stage: string | null;
	sizeBytes: number | null;
	error: string | null;
	createdAt: string;
	expiresAt: string | null;
};

function size(bytes: number | null): string {
	if (bytes === null) return "-";
	const units = ["B", "KB", "MB", "GB", "TB"];
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit += 1;
	}
	return `${value.toFixed(unit ? 1 : 0)} ${units[unit]}`;
}

export function exportStatusText(row: ExportRow): string {
	const m = getMessage();
	if (row.status === "queued") return m.OFFBOARDING_EXPORT_STATUS_QUEUED;
	if (row.status === "running") return m.OFFBOARDING_EXPORT_STATUS_RUNNING(row.progress, row.stage);
	if (row.status === "ready") return m.OFFBOARDING_EXPORT_STATUS_READY(row.expiresAt ? new Date(row.expiresAt).toLocaleDateString() : "-");
	if (row.status === "failed") return m.OFFBOARDING_EXPORT_STATUS_FAILED(row.error);
	return m.OFFBOARDING_EXPORT_STATUS_EXPIRED;
}

/** Exports and their state; a ready one can be downloaded. */
export default function ExportList({ rows }: { rows: ExportRow[] }) {
	const m = getMessage();
	if (!rows.length) return <p className="text-xs text-stone-500 dark:text-stone-400">{m.OFFBOARDING_EXPORT_EMPTY}</p>;
	return (
		<ul className="divide-y divide-stone-200 rounded-md border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
			{rows.map((row) => (
				<li key={row.id} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
					<div className="flex min-w-0 flex-col">
						<span className="text-stone-900 dark:text-stone-100">{exportStatusText(row)}</span>
						<span className="text-stone-500 dark:text-stone-400">
							{m.OFFBOARDING_EXPORT_REQUESTED} {new Date(row.createdAt).toLocaleString()} · {m.OFFBOARDING_EXPORT_SIZE} {size(row.sizeBytes)}
						</span>
					</div>
					{row.status === "ready" ? (
						<Button asChild variant="outline" size="sm" className="h-7 text-xs">
							<a href={`/api/organisation/export/${row.id}/download`}>
								<Download className="mr-1.5 h-3.5 w-3.5" />
								{m.OFFBOARDING_EXPORT_DOWNLOAD}
							</a>
						</Button>
					) : null}
				</li>
			))}
		</ul>
	);
}
