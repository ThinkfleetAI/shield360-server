"use client";

// SHIELD: feature flags — schedules, automations and experiments each act on a
// flag, so their create buttons wait for one. This says so, and offers to
// create the first flag, instead of leaving a grey button with no reason.

import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";

export default function NeedsFlagNote({ what, onCreateFlag }: { what: "schedules" | "automations" | "experiments"; onCreateFlag?: () => void }) {
	const m = getMessage();
	return (
		<div role="note" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-100">
			<span>{m.FLAGS_NEEDS_FLAG[what]}</span>
			{onCreateFlag ? (
				<Button size="sm" variant="outline" onClick={onCreateFlag}>
					<Plus className="mr-1 size-3.5" aria-hidden />
					{m.FLAGS_NEEDS_FLAG_CREATE}
				</Button>
			) : null}
		</div>
	);
}
