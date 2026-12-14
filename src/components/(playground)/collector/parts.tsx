"use client";

// Pieces the Visibility tabs share, so a number or a table reads the same on
// every one of them.

import Link from "next/link";
import { Bot } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import getMessage from "@/constants/messages";
import { formatCompactNumber } from "@/components/(playground)/manage-dashboard/board-creator/utils/formatters";

export function StatTile({
	heading,
	value,
	icon: Icon,
	href,
}: {
	heading: string;
	value: string;
	icon: typeof Bot;
	/** SHIELD: page standard — the list behind the number. */
	href?: string;
}) {
	const card = (
		<Card className={`relative h-full overflow-hidden${href ? " transition-shadow group-hover:shadow-md" : ""}`}>
			<CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
				<CardTitle className="text-sm font-medium text-stone-950 dark:text-white">{heading}</CardTitle>
				<span className="absolute -right-2 -top-2 rounded-bl-3xl bg-stone-200 p-3 dark:bg-stone-800">
					<Icon className="size-6 text-stone-500 dark:text-stone-100" />
				</span>
			</CardHeader>
			<CardContent>
				<div className="max-w-full truncate text-3xl font-semibold text-primary" title={value}>
					{value}
				</div>
			</CardContent>
		</Card>
	);
	if (!href) return card;
	return (
		<Link href={href} aria-label={getMessage().TILE_OPEN(heading)} className="group block rounded-xl focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-stone-950 dark:focus-visible:ring-stone-300">
			{card}
		</Link>
	);
}

export function TopTable({
	title,
	note,
	columns,
	rows,
	empty,
	onOpenRow,
}: {
	title: string;
	/** A line under the title saying what the numbers measure. */
	note?: string;
	columns: { header: string; align?: "right" }[];
	rows: (string | number)[][];
	empty: string;
	/** Opens a row. Omit to leave rows inert. */
	onOpenRow?: (row: (string | number)[]) => void;
}) {
	return (
		<Card>
			<CardHeader className="pb-2">
				<CardTitle className="text-sm font-medium">{title}</CardTitle>
				{note && <p className="text-xs text-stone-500 dark:text-stone-400">{note}</p>}
			</CardHeader>
			<CardContent className="p-0">
				{rows.length === 0 ? (
					<p className="px-6 pb-4 text-sm text-stone-500 dark:text-stone-400">{empty}</p>
				) : (
					<table className="w-full text-sm">
						<thead>
							<tr className="border-b border-stone-200 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
								{columns.map((column) => (
									<th
										key={column.header}
										className={`px-6 py-2 font-medium ${column.align === "right" ? "text-right" : "text-left"}`}
									>
										{column.header}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{rows.map((row, index) => (
								<tr
									key={index}
									{...(onOpenRow
										? {
												role: "button",
												tabIndex: 0,
												onClick: () => onOpenRow(row),
												onKeyDown: (event: React.KeyboardEvent) => {
													if (event.key === "Enter" || event.key === " ") {
														event.preventDefault();
														onOpenRow(row);
													}
												},
											}
										: {})}
									className={`border-b border-stone-100 last:border-0 dark:border-stone-900 ${
										onOpenRow
											? "cursor-pointer outline-hidden hover:bg-stone-50 focus:bg-stone-50 dark:hover:bg-stone-900 dark:focus:bg-stone-900"
											: ""
									}`}
								>
									{row.map((cell, cellIndex) => (
										<td
											key={cellIndex}
											className={`px-6 py-2 ${columns[cellIndex]?.align === "right" ? "text-right" : "text-left"} ${
												cellIndex === 0 ? "text-stone-700 dark:text-stone-200" : "text-stone-500 dark:text-stone-400"
											}`}
										>
											{typeof cell === "number" ? formatCompactNumber(cell) : cell}
										</td>
									))}
								</tr>
							))}
						</tbody>
					</table>
				)}
			</CardContent>
		</Card>
	);
}
