"use client";

import { useEffect } from "react";
import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import getMessage from "@/constants/messages";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from "@/components/ui/sheet";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import EntityLink from "@/components/(playground)/collector/entity-link";
// SHIELD: sensitive-value reveal.
import RevealValue from "./reveal-value";
// SHIELD: credential findings — viewed from the credential store, or why not.
import CredentialValue from "./credential-value";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
import { logSpanHref } from "@/lib/platform/logs/links";

// One finding, opened.
//
// Two questions, and deliberately not a third. How far did this value reach,
// and where did it come from — but not what the surrounding text says. The
// content stays where it was captured; a reviewer who needs to read it follows
// the trace link, so seeing it is a deliberate step rather than a side effect
// of opening a compliance report.

export type FindingRow = {
	entity: string;
	severity: string;
	confidence: number;
	excerpt: string;
	field: string;
	user_name: string;
	host_name: string;
	found_at: string;
	rule_id: string;
	match_hash: string;
	subject_id: string;
	connector_type: string;
	source: string;
	/** SHIELD: security per app — the app the text came from, or "". */
	service_name?: string;
	/** SHIELD: sensitive-value reveal — where in the field the value starts. */
	start?: number;
};

type Context = {
	spread: {
		occurrences: number;
		texts: number;
		people: string[];
		machines: string[];
		fields: string[];
		firstSeen: string | null;
		lastSeen: string | null;
	};
	origin: {
		traceId: string;
		spanId: string;
		service: string;
		spanName: string;
		session: string;
		model: string;
		repository: string;
		timestamp: string;
	} | null;
};

const SEVERITY_STYLES: Record<string, string> = {
	critical: "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300",
	high: "bg-orange-100 text-orange-700 dark:bg-orange-950 dark:text-orange-300",
	medium: "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
	low: "bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-300",
};

function label(value: string): string {
	return value.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function Row({ name, value, linkKind }: { name: string; value: string; linkKind?: "person" | "computer" }) {
	if (!value) return null;
	return (
		<div className="flex items-start justify-between gap-4 py-1.5 text-sm">
			<span className="text-stone-500 dark:text-stone-400 shrink-0">{name}</span>
			<span className="text-stone-800 dark:text-stone-200 text-right break-all">
				{linkKind ? <EntityLink kind={linkKind} name={value} /> : value}
			</span>
		</div>
	);
}

export default function FindingDetail({
	finding,
	onClose,
}: {
	finding: FindingRow | null;
	onClose: () => void;
}) {
	// SHIELD: workspace isolation — links to another workspace's pages go through the gate.
	const inWorkspace = useWorkspaceHref();
	const context = useFetchWrapper<Context[]>();

	useEffect(() => {
		if (!finding) return;
		context.fireRequest({
			body: JSON.stringify({
				matchHash: finding.match_hash,
				subjectId: finding.subject_id,
			}),
			requestType: "POST",
			url: "/api/inspection/findings/context",
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [finding?.match_hash, finding?.subject_id]);

	const detail = Array.isArray(context.data) ? context.data[0] : null;
	const spread = detail?.spread;
	const origin = detail?.origin;

	return (
		<Sheet open={Boolean(finding)} onOpenChange={(open) => !open && onClose()}>
			<SheetContent className="w-full sm:max-w-lg overflow-y-auto">
				{finding ? (
					<>
						<SheetHeader>
							<SheetTitle className="flex items-center gap-2">
								{label(finding.entity)}
								<Badge
									className={SEVERITY_STYLES[finding.severity] || SEVERITY_STYLES.low}
								>
									{finding.severity}
								</Badge>
							</SheetTitle>
							<SheetDescription>
								Found by {finding.connector_type} using {finding.rule_id}.
							</SheetDescription>
						</SheetHeader>

						<div className="mt-4 flex flex-col gap-4">
							<section>
								<h3 className="text-xs uppercase tracking-wide text-stone-400 mb-1">
									The finding
								</h3>
								{/* The redacted sample is all that was ever stored. */}
								<div className="rounded-sm border border-stone-200 dark:border-stone-700 px-3 py-2 font-mono text-sm text-stone-700 dark:text-stone-200">
									{finding.excerpt || "—"}
								</div>
								{/* SHIELD: sensitive data from guards — a guard keeps no text, so there is nothing to reveal. */}
								{finding.source === "guard" ? (
									<p className="mt-1 text-xs text-stone-500 dark:text-stone-400">{getMessage().SENSITIVE_DATA_GUARD_NOTE}</p>
								) : (
									<>
										<p className="mt-1 text-xs text-stone-500 dark:text-stone-400">
											{getMessage().SENSITIVE_REVEAL_FINDING_NOTE}
										</p>
										<RevealValue finding={finding} />
										<CredentialValue finding={finding} />
									</>
								)}
								<Row name="Confidence" value={`${Math.round(finding.confidence * 100)}%`} />
								<Row name="Field" value={getMessage().SENSITIVE_DATA_FIELD_LABELS[finding.field] ?? finding.field} />
								<Row name="Reported" value={finding.found_at} />
							</section>

							<section>
								<h3 className="text-xs uppercase tracking-wide text-stone-400 mb-1">
									Where this value reached
								</h3>
								{spread ? (
									<>
										<Row
											name="Occurrences"
											value={`${spread.occurrences} in ${spread.texts} texts`}
										/>
										<Row name="People" value={spread.people.join(", ")} />
										<Row name="Machines" value={spread.machines.join(", ")} />
										<Row name="Fields" value={spread.fields.join(", ")} />
										<Row name="First seen" value={spread.firstSeen || ""} />
										<Row name="Last seen" value={spread.lastSeen || ""} />
									</>
								) : (
									<p className="text-sm text-stone-500 dark:text-stone-400">
										{context.isLoading ? "Looking…" : "No other occurrences."}
									</p>
								)}
							</section>

							<section>
								<h3 className="text-xs uppercase tracking-wide text-stone-400 mb-1">
									Where it came from
								</h3>
								<Row name="Person" value={finding.user_name} linkKind="person" />
								<Row name="Machine" value={finding.host_name} linkKind="computer" />
								<Row name="Source" value={finding.source} />
								{origin ? (
									<>
										<Row name="Service" value={origin.service} />
										<Row name="Span" value={origin.spanName} />
										<Row name="Model" value={origin.model} />
										<Row name="Session" value={origin.session} />
										<Row name="Repository" value={origin.repository} />
										<Row name="Recorded" value={origin.timestamp} />
										{origin.traceId ? (
											<Link
												// SHIELD: workspace detail drawers — the finding's own span, in this workspace's trace explorer.
												href={inWorkspace(origin.spanId ? logSpanHref({ spanId: origin.spanId, traceId: origin.traceId }) : "/logs/traces") ?? ""}
												className="mt-2 inline-flex items-center gap-1.5 text-sm text-blue-600 dark:text-blue-400 hover:underline"
											>
												Open the trace
												<ExternalLink className="w-3.5 h-3.5" />
											</Link>
										) : null}
										<p className="mt-1 text-xs text-stone-500 dark:text-stone-400">
											The text itself is in the trace, not here.
										</p>
									</>
								) : (
									<p className="text-sm text-stone-500 dark:text-stone-400">
										{context.isLoading
											? "Looking…"
											: "The span this came from is no longer retained."}
									</p>
								)}
							</section>
						</div>
					</>
				) : null}
			</SheetContent>
		</Sheet>
	);
}
