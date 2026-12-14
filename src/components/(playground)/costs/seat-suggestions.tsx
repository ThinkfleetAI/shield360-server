"use client";

import { useEffect } from "react";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import { planLabel } from "@/components/(playground)/costs/tool-label";
import type { SeatSuggestion } from "@/lib/platform/collector/seat-suggestions";

// SHIELD: "Add this subscription" — a paid plan the collector reports a
// person signed in to with no seat on file, pre-filled from the catalog
// (plan, list price, person). One click creates it, or adds the seat to the
// subscription already on file; the server checks permission and audits it.

export default function SeatSuggestions({ onAdded }: { onAdded: () => void }) {
	const m = getMessage();
	const list = useFetchWrapper<SeatSuggestion[]>();
	const mutate = useFetchWrapper();

	const load = () => list.fireRequest({ requestType: "GET", url: "/api/subscriptions/suggestions" });
	useEffect(() => {
		load();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	const accept = (s: SeatSuggestion, planKey: string) =>
		mutate.fireRequest({
			body: JSON.stringify({ userName: s.userName, tool: s.tool, planKey }),
			requestType: "POST",
			url: "/api/subscriptions/suggestions",
			successCb: () => {
				toast.success(m.SEAT_SUGGESTION_ADDED, { id: "subscriptions" });
				load();
				onAdded();
			},
			failureCb: (err?: string) => toast.error(err || m.CANNOT_CONNECT_TO_SERVER, { id: "subscriptions" }),
		});

	if (list.error) return <p className="text-xs text-red-700 dark:text-red-400">{m.SEAT_SUGGESTIONS_FAILED}</p>;
	const rows = Array.isArray(list.data) ? list.data : [];
	if (!rows.length) return null;

	return (
		<section className="flex flex-col gap-2 rounded-md border border-amber-200 bg-amber-50/50 p-4 dark:border-amber-900/60 dark:bg-amber-950/20">
			<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.SEAT_SUGGESTIONS_TITLE}</h3>
			<p className="max-w-3xl text-xs text-stone-600 dark:text-stone-400">{m.SEAT_SUGGESTIONS_INTRO}</p>
			<ul className="divide-y divide-amber-100 text-sm dark:divide-amber-900/40">
				{rows.map((s) => (
					<li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
						<div>
							<span className="font-medium text-stone-900 dark:text-stone-100">{s.userName}</span>
							<span className="text-stone-500 dark:text-stone-400"> · {m.SEAT_SUGGESTION_TOOL[s.tool] ?? s.tool}</span>
							<div className="text-xs text-stone-500 dark:text-stone-400">{m.SEAT_SUGGESTION_REPORTED(planLabel(s.reportedPlan), s.tier)}</div>
						</div>
						<DemoReadOnly>
							<div className="flex flex-wrap gap-2">
								{s.action === "seat" ? (
									<Button size="sm" variant="outline" disabled={mutate.isLoading} onClick={() => accept(s, s.choices[0].planKey)}>
										<Plus className="mr-1.5 h-3.5 w-3.5" />
										{m.SEAT_SUGGESTION_SEAT(s.subscriptionName)}
									</Button>
								) : (
									s.choices.map((c) => (
										<Button key={c.planKey} size="sm" variant="outline" disabled={mutate.isLoading} onClick={() => accept(s, c.planKey)}>
											<Plus className="mr-1.5 h-3.5 w-3.5" />
											{m.SEAT_SUGGESTION_ADD(c.name, c.seatCostMonthly == null ? null : `$${c.seatCostMonthly}`)}
										</Button>
									))
								)}
							</div>
						</DemoReadOnly>
					</li>
				))}
			</ul>
		</section>
	);
}
