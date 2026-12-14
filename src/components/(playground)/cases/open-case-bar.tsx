"use client";

/**
 * SHIELD: security cases — bulk triage from the violations feed. The rows
 * picked become one case, or one case per person. Only their ids are sent;
 * the server reads each event back, and seals who it is about.
 */

import Link from "next/link";
import { useState } from "react";
import { FolderPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import type { FeedRow } from "@/lib/platform/compliance/violations-feed";
import { caseHref, type CaseView } from "@/lib/platform/cases/types";
import { casesApi } from "./parts";

/**
 * A feed row as case evidence: its kind and id only. The server reads the
 * event back from the tenant's own data and takes what it says, and who it is
 * about, from there.
 */
export function feedRowEvidence(r: FeedRow) {
	return { kind: r.detailRef.kind === "guard_event" && r.category === "sensitive_data" ? "data_protection" : "violation", ref: r.id };
}

export default function OpenCaseBar({ rows, onClear }: { rows: FeedRow[]; onClear: () => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	if (!rows.length) return null;
	const open = async (group: "single" | "per_subject") => {
		setBusy(true);
		try {
			const data = await casesApi<{ cases: CaseView[] }>("/api/cases", { method: "POST", body: JSON.stringify({ group, evidence: rows.map(feedRowEvidence) }) });
			const first = data.cases[0];
			toast.success(
				<span>
					{m.CASES_OPENED(data.cases.length)}{" "}
					{first ? (
						<Link href={data.cases.length === 1 ? caseHref(first.id) : "/cases"} className="underline">
							{m.CASES_OPEN_LINK}
						</Link>
					) : null}
				</span>,
				{ id: "case-bulk" }
			);
			onClear();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.CASE_SAVE_FAILED, { id: "case-bulk" });
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-stone-200 bg-stone-50 px-3 py-2 text-xs text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300" data-testid="open-case-bar">
			<FolderPlus className="h-4 w-4" aria-hidden />
			<span className="font-medium">{m.CASES_SELECTED(rows.length)}</span>
			<DemoReadOnly>
				<Button size="sm" disabled={busy} onClick={() => open("single")}>
					{m.CASES_OPEN_ONE}
				</Button>
			</DemoReadOnly>
			<DemoReadOnly>
				<Button size="sm" variant="outline" disabled={busy} onClick={() => open("per_subject")}>
					{m.CASES_OPEN_PER_PERSON}
				</Button>
			</DemoReadOnly>
			<Button size="sm" variant="ghost" disabled={busy} onClick={onClear}>
				{m.CASES_CLEAR_SELECTION}
			</Button>
		</div>
	);
}
