"use client";

// A person's seats on paid AI tools, and what vendors billed for them
// personally (Cursor usage, for instance), from the AI spend connectors.

import { useEffect } from "react";
import { Badge } from "@/components/ui/badge";
import { spendTypeLabel } from "@/lib/platform/connectors/spend/descriptors";
import type { PersonVendorSpend } from "@/lib/platform/spend/read";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const money = (value: number, currency = "USD") => value.toLocaleString(undefined, { style: "currency", currency, maximumFractionDigits: 2 });
const IDLE_MS = 30 * 86_400_000;

export default function PersonVendorSpendCard({ userName, window }: { userName: string; window: { start?: string; end?: string } }) {
	const spend = useFetchWrapper<PersonVendorSpend>();
	useEffect(() => {
		if (!userName) return;
		spend.fireRequest({
			requestType: "POST",
			url: "/api/visibility/vendor-spend",
			body: JSON.stringify({ userName, timeLimit: window }),
			responseDataKey: "data",
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [userName, window.start, window.end]);
	const data = spend.data;
	if (!data || (!data.seats.length && !data.billed.length)) return null;
	return (
		<div className="flex flex-col gap-2 rounded-md border border-stone-200 p-4 dark:border-stone-800">
			<span className="text-sm font-medium">Paid AI seats</span>
			<div className="flex flex-wrap gap-2">
				{data.seats.map((s) => {
					const idle = s.activityReported && (!s.lastActiveAt || Date.now() - Date.parse(s.lastActiveAt) > IDLE_MS);
					return (
						<Badge key={`${s.source}:${s.product}`} variant="outline" className={`gap-1 font-normal ${idle ? "border-amber-300 text-amber-700" : ""}`}>
							{s.product} · {money(s.monthlyCost)}/mo · {!s.activityReported ? "use not reported" : s.lastActiveAt ? `last used ${formatDateTime(s.lastActiveAt)}` : "never used"}
						</Badge>
					);
				})}
			</div>
			{data.billed.length > 0 && (
				<ul className="text-xs text-stone-600 dark:text-stone-300">
					{data.billed.map((b) => (
						<li key={`${b.product}:${b.item}`}>
							{b.product}: {money(b.amount, b.currency)} <span className="text-stone-500">({b.item})</span>
						</li>
					))}
				</ul>
			)}
			<span className="text-[11px] text-stone-500">From {Array.from(new Set(data.seats.map((s) => spendTypeLabel(s.source, s.product)))).join(", ") || "vendor billing"}.</span>
		</div>
	);
}
