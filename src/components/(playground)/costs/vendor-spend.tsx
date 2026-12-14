"use client";

// What the AI vendors actually billed over the report's window, next to
// Shield360's own estimate from observed usage — and every vendor seat, with
// the ones nobody has used in thirty days called out.

import { useEffect, useState } from "react";
import Link from "next/link";
import { Receipt } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { spendTypeLabel } from "@/lib/platform/connectors/spend/descriptors";
import type { VendorSpend } from "@/lib/platform/spend/read";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const money = (value: number, currency = "USD") =>
	value.toLocaleString(undefined, { style: "currency", currency, maximumFractionDigits: value >= 100 ? 0 : 2 });

function Table({ head, rows }: { head: string[]; rows: (string | number | React.ReactNode)[][] }) {
	return (
		<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
			<table className="w-full text-xs">
				<thead>
					<tr className="border-b border-stone-200 text-left text-stone-500 dark:border-stone-800">
						{head.map((h, i) => (
							<th key={h} className={`px-3 py-2 font-medium ${i > 0 && i >= head.length - 2 ? "text-right" : ""}`}>
								{h}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{rows.map((row, r) => (
						<tr key={r} className="border-b border-stone-100 last:border-0 dark:border-stone-900">
							{row.map((cell, i) => (
								<td key={i} className={`px-3 py-1.5 ${i > 0 && i >= head.length - 2 ? "text-right tabular-nums" : ""}`}>
									{cell}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

export default function VendorSpendSection({
	window,
	estimate,
	currency,
}: {
	window: { start: string; end: string };
	/** Shield360's estimate at API rates for the same window. */
	estimate: number;
	currency: string;
}) {
	const spend = useFetchWrapper<VendorSpend>();
	const [showIdle, setShowIdle] = useState(false);
	useEffect(() => {
		spend.fireRequest({
			requestType: "POST",
			url: "/api/visibility/vendor-spend",
			body: JSON.stringify({ timeLimit: { start: window.start, end: window.end } }),
			responseDataKey: "data",
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [window.start, window.end]);

	const data = spend.data;
	return (
		<section className="rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-950">
			<div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 px-4 py-3 dark:border-stone-800">
				<div className="flex items-center gap-2">
					<Receipt className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
					<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">Billed by vendors</h2>
				</div>
				<Link href="/connectors" className="text-xs text-stone-500 underline underline-offset-2">
					AI spend connectors
				</Link>
			</div>
			<div className="flex flex-col gap-4 px-4 py-3">
				{!data ? (
					<p className="text-xs text-stone-500">{spend.isLoading ? "Loading…" : ""}</p>
				) : !data.connected ? (
					<p className="text-sm text-stone-500">
						Connect OpenAI, Anthropic, GitHub Copilot, Cursor, ChatGPT Enterprise, Azure OpenAI or Amazon Bedrock to see what was actually billed
						here, beside Shield360&apos;s estimate, and which paid seats go unused.{" "}
						<Link href="/connectors" className="underline underline-offset-2">
							Add a connector
						</Link>
					</p>
				) : (
					<>
						<div className="flex flex-wrap gap-8">
							<div>
								<div className="text-xl font-semibold tabular-nums">{money(data.total, data.currency)}</div>
								<div className="text-xs text-stone-500">Billed by connected vendors</div>
							</div>
							<div>
								<div className="text-xl font-semibold tabular-nums text-stone-600 dark:text-stone-300">{money(estimate, currency)}</div>
								<div className="text-xs text-stone-500">Shield360&apos;s estimate at API rates (observed usage)</div>
							</div>
						</div>
						<p className="text-xs text-stone-500">
							The two differ by design: vendors bill every key and seat, including use Shield360 does not see; the estimate covers only what the
							collector and SDK observed, priced at list rates. A large gap is where to look.
						</p>
						<Table
							head={["Vendor", "Product", "Billed"]}
							rows={data.byProduct.map((p) => [spendTypeLabel(p.source, p.product), p.product, money(p.amount, p.currency)])}
						/>
						<div className="grid gap-4 xl:grid-cols-2">
							{data.byProject.length > 0 && (
								<Table head={["Product", "Project / workspace", "Billed"]} rows={data.byProject.map((p) => [p.product, p.project, money(p.amount, data.currency)])} />
							)}
							{data.byItem.length > 0 && (
								<Table head={["Product", "Model / line item", "Billed"]} rows={data.byItem.map((p) => [p.product, p.item, money(p.amount, data.currency)])} />
							)}
						</div>
						{data.seats.length > 0 && (
							<div className="flex flex-col gap-2">
								<h3 className="text-xs font-semibold text-stone-700 dark:text-stone-300">Seats</h3>
								<Table
									head={["Product", "Assigned", "Used in 30 days", "Not used in 30 days", "Monthly cost"]}
									rows={data.seats.map((s) => [
										s.product,
										s.assigned,
										s.unknown === s.assigned ? <span className="text-stone-400">not reported</span> : s.active30,
										s.unknown === s.assigned ? (
											<span className="text-stone-400" title="This vendor does not report when a seat was used.">not reported</span>
										) : s.idle ? (
											<span className="font-semibold text-amber-700">{s.idle}</span>
										) : (
											0
										),
										money(s.monthlyCost, data.currency),
									])}
								/>
								{data.idleSeats.length > 0 && (
									<div className="flex flex-col gap-2">
										<button type="button" className="w-fit text-xs underline underline-offset-2" onClick={() => setShowIdle((v) => !v)}>
											{showIdle ? "Hide" : "Show"} the {data.idleSeats.length} seats not used in 30 days (
											{money(
												data.idleSeats.reduce((sum, s) => sum + s.monthlyCost, 0),
												data.currency
											)}{" "}
											a month)
										</button>
										{showIdle && (
											<Table
												head={["Product", "Holder", "Last used", "Monthly cost"]}
												rows={data.idleSeats.map((s) => [
													s.product,
													s.displayName && s.displayName !== s.user ? `${s.displayName} (${s.user})` : s.user,
													s.lastActiveAt ? formatDateTime(s.lastActiveAt) : <Badge variant="outline">never</Badge>,
													money(s.monthlyCost, data.currency),
												])}
											/>
										)}
									</div>
								)}
							</div>
						)}
					</>
				)}
			</div>
		</section>
	);
}
