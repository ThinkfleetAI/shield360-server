"use client";

import { useState, type ReactNode } from "react";
import getMessage from "@/constants/messages";
import type { CaseSummary, FindingSummary } from "@/lib/workspaces/detail-summaries";
import { formatDateTime } from "@/utils/date";
import DetailSheet, { DetailFacts, DetailTrigger, useDetailRead } from "../detail-sheet";

// SHIELD: workspace detail drawers — a security case named on a Compliance
// finding, and a compliance finding named on a Security case. Each reads a
// narrow route through the record the page already shows, which returns only
// the fields below (lib/workspaces/detail-summaries.ts): never who a case is
// about, its evidence or notes, nor a finding's owner or recorded text.

const when = (value: string | null | undefined) => (value ? formatDateTime(value) : "");

/** The case a compliance finding was raised from (Compliance's findings). */
export function SourceCaseSheet({ findingId, open, onOpenChange }: { findingId: string; open: boolean; onOpenChange: (open: boolean) => void }) {
	const m = getMessage();
	const [read, retry] = useDetailRead<CaseSummary>(open ? `/api/governance/findings/${encodeURIComponent(findingId)}/source-case` : null);
	return (
		<DetailSheet
			open={open}
			onOpenChange={onOpenChange}
			title={read.state === "ready" ? read.data.title : m.WORKSPACE_DETAIL_CASE_TITLE}
			description={m.WORKSPACE_DETAIL_CASE_DESCRIPTION}
			read={read}
			onRetry={retry}
			testId="source-case-sheet"
		>
			{(c) => (
				<DetailFacts
					rows={[
						{ label: m.WORKSPACE_DETAIL_STATUS, value: m.CASE_STATUS_LABELS[c.status] || c.status },
						{ label: m.WORKSPACE_DETAIL_SEVERITY, value: m.CASE_SEVERITY_LABELS[c.severity] || c.severity },
						{ label: m.WORKSPACE_DETAIL_SOURCE, value: m.CASE_SOURCE_LABELS[c.source] || c.source },
						{ label: m.WORKSPACE_DETAIL_OPENED, value: when(c.createdAt) },
						{ label: m.WORKSPACE_DETAIL_DUE, value: when(c.slaDueAt) },
						{ label: m.WORKSPACE_DETAIL_CASE_BREACHED, value: c.breached ? m.WORKSPACE_DETAIL_CASE_BREACHED : "" },
						{ label: m.WORKSPACE_DETAIL_CLOSED, value: when(c.closedAt) },
						{ label: m.WORKSPACE_DETAIL_CASE_EVIDENCE, value: c.evidenceCount.toLocaleString() },
					]}
				/>
			)}
		</DetailSheet>
	);
}

/** The finding a security case was escalated to (Security's cases). */
export function LinkedFindingSheet({ caseId, open, onOpenChange }: { caseId: string; open: boolean; onOpenChange: (open: boolean) => void }) {
	const m = getMessage();
	const [read, retry] = useDetailRead<FindingSummary>(open ? `/api/cases/${encodeURIComponent(caseId)}/finding` : null);
	return (
		<DetailSheet
			open={open}
			onOpenChange={onOpenChange}
			title={read.state === "ready" ? read.data.title : m.WORKSPACE_DETAIL_FINDING_TITLE}
			description={m.WORKSPACE_DETAIL_FINDING_DESCRIPTION}
			read={read}
			onRetry={retry}
			testId="linked-finding-sheet"
		>
			{(f) => (
				<DetailFacts
					rows={[
						{ label: m.WORKSPACE_DETAIL_STATUS, value: m.FINDING_STATUS_LABELS[f.status] || f.status },
						{ label: m.WORKSPACE_DETAIL_SEVERITY, value: m.FINDING_SEVERITY_LABELS[f.severity] || f.severity },
						{ label: m.WORKSPACE_DETAIL_FINDING_FRAMEWORK, value: f.framework },
						{ label: m.WORKSPACE_DETAIL_FINDING_CONTROLS, value: f.controlIds.join(", ") },
						{ label: m.WORKSPACE_DETAIL_DUE, value: f.dueDate },
						{ label: m.WORKSPACE_DETAIL_FINDING_ACTION_DONE, value: when(f.actionDoneAt) },
						{ label: m.WORKSPACE_DETAIL_OPENED, value: when(f.createdAt) },
						{ label: m.WORKSPACE_DETAIL_CLOSED, value: when(f.closedAt) },
					]}
				/>
			)}
		</DetailSheet>
	);
}

/** A finding's source, "Security case", that opens the case's panel (Compliance's findings). */
export function SourceCaseLink({ findingId, children }: { findingId: string; children: ReactNode }) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<DetailTrigger onOpen={() => setOpen(true)}>{children}</DetailTrigger>
			<SourceCaseSheet findingId={findingId} open={open} onOpenChange={setOpen} />
		</>
	);
}

/** A case's "linked finding", that opens the finding's panel (Security's cases). */
export function LinkedFindingLink({ caseId, children }: { caseId: string; children: ReactNode }) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<DetailTrigger onOpen={() => setOpen(true)}>{children}</DetailTrigger>
			<LinkedFindingSheet caseId={caseId} open={open} onOpenChange={setOpen} />
		</>
	);
}
