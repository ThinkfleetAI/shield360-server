"use client";

/**
 * SHIELD: AI attack story — one record a step cites, shown in a side panel on
 * the Security screen itself: a trace's spans, a RASP or AI security event, a
 * response-rule action or a detection. Nothing here links to another
 * workspace; the route reads the record behind the case's own authorization.
 */

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import getMessage from "@/constants/messages";
import type { StoryEvidenceDetail } from "@/lib/platform/analyst/case-investigation/attack-story/evidence";
import type { StoryEvidence } from "@/lib/platform/analyst/case-investigation/attack-story/types";
import { formatDateTime } from "@/utils/date";
import { casesApi } from "../parts";

type Load = { state: "loading" } | { state: "ready"; data: StoryEvidenceDetail } | { state: "error"; message: string };

function Fields({ values }: { values: Record<string, unknown> }) {
	const m = getMessage();
	const rows = Object.entries(values).filter(([, v]) => v !== "" && v !== null && v !== undefined && typeof v !== "object");
	return (
		<dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
			{rows.map(([k, v]) => (
				<div key={k} className="contents">
					<dt className="text-tertiary">{m.ATTACK_STORY_PANEL_FIELDS[k] ?? k}</dt>
					<dd className="text-text-primary wrap-break-word">{k === "expiresAt" && typeof v === "string" ? formatDateTime(v) : String(v)}</dd>
				</div>
			))}
		</dl>
	);
}

export default function EvidencePanel({ caseId, evidence, onClose }: { caseId: string; evidence: StoryEvidence | null; onClose: () => void }) {
	const m = getMessage();
	const [load, setLoad] = useState<Load>({ state: "loading" });

	useEffect(() => {
		if (!evidence) return;
		let live = true;
		setLoad({ state: "loading" });
		casesApi<StoryEvidenceDetail>(`/api/cases/${encodeURIComponent(caseId)}/attack-story/evidence?ref=${encodeURIComponent(evidence.ref)}`)
			.then((data) => live && setLoad({ state: "ready", data }))
			.catch((err: unknown) => live && setLoad({ state: "error", message: err instanceof Error ? err.message : m.ATTACK_STORY_PANEL_FAILED }));
		return () => {
			live = false;
		};
	}, [caseId, evidence, m]);

	return (
		<Sheet open={!!evidence} onOpenChange={(open) => !open && onClose()}>
			<SheetContent className="w-full overflow-y-auto sm:max-w-xl" data-testid="attack-story-panel">
				<SheetHeader>
					<SheetTitle>{evidence ? m.ATTACK_STORY_EVIDENCE_KIND_LABELS[evidence.kind] : m.ATTACK_STORY_PANEL_TITLE}</SheetTitle>
					{evidence ? (
						<SheetDescription>
							{evidence.label} · {formatDateTime(evidence.at)}
						</SheetDescription>
					) : null}
				</SheetHeader>
				<div className="mt-4 flex flex-col gap-3">
					{load.state === "loading" ? <Loader2 className="h-4 w-4 animate-spin text-tertiary" aria-hidden /> : null}
					{load.state === "error" ? <p className="text-sm text-error-primary">{load.message}</p> : null}
					{load.state === "ready" ? <Detail detail={load.data} /> : null}
				</div>
			</SheetContent>
		</Sheet>
	);
}

function Detail({ detail }: { detail: StoryEvidenceDetail }) {
	const m = getMessage();
	switch (detail.kind) {
		case "trace":
			if (!detail.spans.length) return <p className="text-sm text-tertiary">{m.ATTACK_STORY_PANEL_EMPTY}</p>;
			return (
				<div className="flex flex-col gap-2">
					<p className="text-sm text-tertiary">{m.ATTACK_STORY_PANEL_SPANS(detail.spans.length)}</p>
					<table className="w-full text-left text-sm">
						<thead className="text-xs text-tertiary">
							<tr>
								<th className="py-1 pr-2 font-medium">{m.ATTACK_STORY_PANEL_SPAN_COLUMNS.name}</th>
								<th className="py-1 pr-2 font-medium">{m.ATTACK_STORY_PANEL_SPAN_COLUMNS.service}</th>
								<th className="py-1 pr-2 text-right font-medium">{m.ATTACK_STORY_PANEL_SPAN_COLUMNS.duration}</th>
								<th className="py-1 font-medium">{m.ATTACK_STORY_PANEL_SPAN_COLUMNS.status}</th>
							</tr>
						</thead>
						<tbody>
							{detail.spans.map((s) => (
								<tr key={s.spanId} className={`border-t border-border-secondary ${s.spanId && detail.evidence.ref.endsWith(s.spanId) ? "bg-bg-secondary" : ""}`}>
									<td className="py-1 pr-2 text-text-primary">
										{s.name}
										{s.edgeEvents.length ? <span className="block text-xs text-tertiary">{s.edgeEvents.map((e) => e.rule).join(", ")}</span> : null}
									</td>
									<td className="py-1 pr-2 text-tertiary">{s.service}</td>
									<td className="py-1 pr-2 text-right tabular-nums text-tertiary">{m.ATTACK_STORY_MS(s.durationMs)}</td>
									<td className={`py-1 tabular-nums ${s.error || s.status >= 500 ? "text-error-primary" : "text-tertiary"}`}>{s.status || (s.error ? m.ATTACK_STORY_PANEL_ERROR : "")}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			);
		case "rasp":
		case "ai_security":
			return detail.event ? <Fields values={{ app: detail.app, ...detail.event }} /> : <p className="text-sm text-tertiary">{m.ATTACK_STORY_PANEL_EMPTY}</p>;
		case "response_action":
			return detail.action ? <Fields values={detail.action} /> : <p className="text-sm text-tertiary">{m.ATTACK_STORY_PANEL_EMPTY}</p>;
		case "detection":
			return detail.facts ? <Fields values={detail.facts} /> : <p className="text-sm text-tertiary">{m.ATTACK_STORY_PANEL_EMPTY}</p>;
		// SHIELD: investigation — a host agent detection.
		case "host":
			return detail.detection ? <Fields values={{ ...detail.detection, evidence: detail.detection.evidence.join(", ") }} /> : <p className="text-sm text-tertiary">{m.ATTACK_STORY_PANEL_EMPTY}</p>;
	}
}
