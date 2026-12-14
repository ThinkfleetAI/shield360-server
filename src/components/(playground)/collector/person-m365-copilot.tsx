"use client";

// SHIELD: a person's Microsoft 365 Copilot use: the last day in each app, and
// counts of their audited interactions. Shown only when the connector has
// something for them.

import { useEffect } from "react";
import { Badge } from "@/components/ui/badge";
import getMessage from "@/constants/messages";
import type { PersonCopilot } from "@/lib/platform/m365-copilot/read";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const IDLE_MS = 30 * 86_400_000;

export default function PersonM365CopilotCard({ userName }: { userName: string }) {
	const m = getMessage();
	const copilot = useFetchWrapper<PersonCopilot>();
	useEffect(() => {
		if (!userName) return;
		copilot.fireRequest({
			requestType: "GET",
			url: `/api/visibility/m365-copilot?user=${encodeURIComponent(userName)}`,
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [userName]);

	if (copilot.error) {
		return <p className="text-xs text-stone-500 dark:text-stone-400">{m.M365_COPILOT_PERSON_ERROR}</p>;
	}
	const data = copilot.data;
	if (!data || (!data.licensed && !data.apps.length && !data.interactions.length)) return null;
	const total = data.interactions.reduce(
		(sum, i) => ({ count: sum.count + i.count, labelled: sum.labelled + i.labelled, policy: sum.policy + i.policyHits, flagged: sum.flagged + i.flagged }),
		{ count: 0, labelled: 0, policy: 0, flagged: 0 }
	);
	return (
		<div className="flex flex-col gap-2 rounded-md border border-stone-200 p-4 dark:border-stone-800">
			<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.M365_COPILOT_PERSON_TITLE}</span>
			{data.apps.length ? (
				<div className="flex flex-wrap gap-2">
					{data.apps.map((a) => {
						const idle = !a.lastActivity || Date.now() - Date.parse(`${a.lastActivity}T00:00:00Z`) > IDLE_MS;
						return (
							<Badge
								key={a.app}
								variant="outline"
								className={`gap-1 font-normal ${idle ? "border-amber-300 text-amber-700 dark:border-amber-800 dark:text-amber-300" : ""}`}
							>
								{m.M365_COPILOT_APP_LABELS[a.app] || a.app} · {m.M365_COPILOT_PERSON_LAST_USED(a.lastActivity)}
							</Badge>
						);
					})}
				</div>
			) : (
				<span className="text-xs text-amber-700 dark:text-amber-300">{m.M365_COPILOT_PERSON_LICENSED_UNUSED}</span>
			)}
			{total.count > 0 && (
				<span className="text-xs text-stone-600 dark:text-stone-300">{m.M365_COPILOT_PERSON_INTERACTIONS(total.count, total.labelled, total.policy, total.flagged)}</span>
			)}
			<span className="text-[11px] text-stone-500 dark:text-stone-400">{m.M365_COPILOT_PERSON_SOURCE}</span>
		</div>
	);
}
