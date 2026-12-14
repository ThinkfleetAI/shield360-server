"use client";

// SHIELD: log triage for spans — the same Triage, error spans against all
// spans under the Traces list's filter and range, opened from the list's
// toolbar. "+ filter" adds the value to the filter bar and closes it.

import { useMemo, useState } from "react";
import { Microscope } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import getMessage from "@/constants/messages";
import { useFilterBar } from "@/components/(playground)/filter-bar/filter-bar-context";
import TriageView from "./triage-view";

/** The list's request body without paging and sorting. */
export function triageBody(filter: Record<string, unknown>): Record<string, unknown> {
	const { offset: _offset, limit: _limit, sorting: _sorting, cursor: _cursor, direction: _direction, ...rest } = filter;
	return rest;
}

export default function SpanTriageButton({ filter, enabled }: { filter: Record<string, unknown>; enabled: boolean }) {
	const m = getMessage();
	const bar = useFilterBar();
	const [open, setOpen] = useState(false);
	const body = useMemo(() => (open && enabled ? triageBody(filter) : null), [enabled, filter, open]);
	return (
		<>
			<Button type="button" variant="outline" size="sm" className="h-7 gap-1.5 text-xs" onClick={() => setOpen(true)} title={m.LOG_TRIAGE_PURPOSE_SPANS}>
				<Microscope className="h-3.5 w-3.5" aria-hidden />
				{m.LOG_MODE_TRIAGE}
			</Button>
			{open ? (
				<Dialog open onOpenChange={setOpen}>
					<DialogContent className="max-h-[90vh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-2xl">
						<DialogHeader>
							<DialogTitle>{m.SPAN_TRIAGE_TITLE}</DialogTitle>
							<DialogDescription>{m.LOG_TRIAGE_PURPOSE_SPANS}</DialogDescription>
						</DialogHeader>
						<TriageView
							signal="traces"
							body={body}
							countBody={bar?.countBody}
							onAddFilter={
								bar
									? (target) => {
											bar.applyValue(target, "include");
											setOpen(false);
										}
									: undefined
							}
						/>
					</DialogContent>
				</Dialog>
			) : null}
		</>
	);
}
