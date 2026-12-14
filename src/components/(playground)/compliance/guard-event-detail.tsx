"use client";

/**
 * One Data protection event, opened: what was stopped and where, the values
 * found (type, keyed fingerprint and vault secret — never any character of
 * the value) and how often each has turned up, the rest of the session,
 * and the same person's other recent events. A fingerprint is a way into
 * every event where the same value was found.
 */

import { useEffect } from "react";
import Link from "next/link";
import { Fingerprint } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import IntermediateState from "@/components/(playground)/intermediate-state";
import EntityLink from "@/components/(playground)/collector/entity-link";
import type { GuardEventDetail, GuardEventRow } from "@/lib/platform/compliance/guard-events";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { clientLabel, kindLabel, OutcomeBadge, sourceLabel, targetLabel } from "@/components/(playground)/compliance/labels";
import getMessage from "@/constants/messages";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<>
			<dt className="text-stone-500 dark:text-stone-400">{label}</dt>
			<dd className="min-w-0 wrap-break-word text-stone-900 dark:text-stone-100">{children}</dd>
		</>
	);
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
	return (
		<section className="space-y-2">
			<h3 className="text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{title}</h3>
			{children}
		</section>
	);
}

function MiniList({ rows, onOpen }: { rows: GuardEventRow[]; onOpen: (id: string) => void }) {
	if (!rows.length) return <p className="text-sm text-stone-500 dark:text-stone-400">None.</p>;
	return (
		<ul className="divide-y divide-stone-100 text-sm dark:divide-stone-800">
			{rows.map((r) => (
				<li key={r.eventId}>
					<button type="button" onClick={() => onOpen(r.eventId)} className="flex w-full items-center gap-2 py-1.5 text-left hover:bg-stone-50 dark:hover:bg-stone-800/50">
						<span className="w-36 shrink-0 tabular-nums text-stone-500 dark:text-stone-400">{formatDateTime(r.occurredAt)}</span>
						<OutcomeBadge value={r.outcome} />
						<span className="truncate text-stone-800 dark:text-stone-200">{r.kinds.map(kindLabel).join(", ") || "—"}</span>
						<span className="ml-auto shrink-0 text-xs text-stone-500 dark:text-stone-400">{clientLabel(r.client)}</span>
					</button>
				</li>
			))}
		</ul>
	);
}

export default function GuardEventDetailSheet({
	eventId,
	onClose,
	onOpen,
	onFingerprint,
}: {
	eventId: string | null;
	onClose: () => void;
	onOpen: (id: string) => void;
	/** Narrow the report to every event where this value was found. */
	onFingerprint: (fingerprint: string) => void;
}) {
	const { data, error, fireRequest, isLoading } = useFetchWrapper<GuardEventDetail>();

	useEffect(() => {
		if (!eventId) return;
		fireRequest({
			body: JSON.stringify({ eventId }),
			requestType: "POST",
			url: "/api/compliance/guard-events/detail",
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [eventId]);

	const m = getMessage();
	const detail = data as GuardEventDetail | undefined;
	const e = detail?.event;

	return (
		<Sheet open={!!eventId} onOpenChange={(open) => !open && onClose()}>
			<SheetContent className="w-full overflow-y-auto sm:max-w-xl">
				<SheetHeader>
					<SheetTitle>Data protection event</SheetTitle>
					<SheetDescription>What was stopped, where, and how often the same values have turned up.</SheetDescription>
				</SheetHeader>

				{isLoading && !e ? (
					<IntermediateState type="loading" />
				) : error || !e || e.eventId !== eventId ? (
					isLoading ? <IntermediateState type="loading" /> : <p className="mt-4 text-sm text-red-600 dark:text-red-400">This event could not be loaded.</p>
				) : (
					<div className="mt-4 space-y-6">
						<Section title="What happened">
							<dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-sm">
								<Row label="Outcome"><OutcomeBadge value={e.outcome} /></Row>
								{e.source === "coding_agent" && (
									<Row label={getMessage().DATA_PROTECTION_POLICY_LABEL}>
										<Link href="/compliance/policies?tab=sensitive-data" className="text-sky-700 underline dark:text-sky-400">
											{getMessage().DATA_PROTECTION_CURRENT_POLICY}
										</Link>
									</Row>
								)}
								<Row label="When">{formatDateTime(e.occurredAt, { dateStyle: "full", timeStyle: "long" })}</Row>
								<Row label="Where">
									{clientLabel(e.client)} <span className="text-stone-500 dark:text-stone-400">({sourceLabel(e.source)})</span>
								</Row>
								<Row label="What was checked">{targetLabel(e.target)}{e.tool ? ` · ${e.tool}` : ""}</Row>
								{e.subject ? (
									<Row label={e.target === "file" ? "File" : e.target === "command" ? "Command" : "Subject"}>
										<code className="rounded-sm bg-stone-100 px-1.5 py-0.5 text-xs dark:bg-stone-800">{e.subject}</code>
									</Row>
								) : null}
								<Row label="Person"><EntityLink kind="person" name={e.userName} /></Row>
								<Row label="Computer"><EntityLink kind="computer" name={e.hostName} /></Row>
								{e.environment ? <Row label="Environment">{e.environment}</Row> : null}
								{e.model ? <Row label="Model">{e.model}</Row> : null}
								{e.sessionId ? <Row label="Session"><code className="text-xs">{e.sessionId}</code></Row> : null}
								<Row label="Guard">{e.guardName || "—"}</Row>
								{e.overrideReason ? <Row label={m.GUARD_EVENTS_OVERRIDE_REASON}>{e.overrideReason}</Row> : null}
								{e.policyVersion ? (
									<Row label={m.GUARD_EVENTS_POLICY_VERSION}>
										<code className="text-xs">{e.policyVersion}</code>
									</Row>
								) : null}
								<Row label="Event ID"><code className="text-xs">{e.eventId}</code></Row>
							</dl>
						</Section>

						<Section title="Values found">
							{e.findings.length ? (
								<ul className="space-y-2">
									{e.findings.map((f, i) => {
										const h = detail.fingerprints.find((x) => x.fingerprint === f.fingerprint);
										return (
											<li key={`${f.kind}-${i}`} className="rounded-md border border-stone-200 p-3 dark:border-stone-800">
												<div className="flex items-center justify-between gap-2">
													<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{kindLabel(f.kind)}</span>
													<code className="rounded-sm bg-stone-100 px-1.5 py-0.5 text-sm dark:bg-stone-800" title={f.fingerprint ? `${m.CREDENTIAL_FINGERPRINT_LABEL}: ${f.fingerprint}` : undefined}>
														{f.masked}
													</code>
												</div>
												{f.vaultRef ? (
													<p className="mt-1 text-xs text-stone-600 dark:text-stone-300" title={m.CREDENTIAL_VAULT_REF_HINT}>
														{m.CREDENTIAL_VAULT_REF_LABEL}:{" "}
														{/* SHIELD: workspace isolation — the vault is Engineering's page. */}
														<span className="font-medium">{f.vaultRef.name}</span>
													</p>
												) : null}
												{h ? (
													<div className="mt-2 space-y-1 text-xs text-stone-600 dark:text-stone-300">
														<p>
															{m.CREDENTIAL_SEEN_SUMMARY(h.events, h.blocked, h.people.length, h.computers.length)} — {m.CREDENTIAL_SEEN_RANGE(formatDateTime(h.firstSeen), formatDateTime(h.lastSeen))}
														</p>
														{h.people.length ? (
															<p className="flex flex-wrap gap-x-2">
																{h.people.map((p) => (
																	<EntityLink key={p} kind="person" name={p} className="underline" />
																))}
															</p>
														) : null}
														<button
															type="button"
															onClick={() => onFingerprint(h.fingerprint)}
															className="inline-flex items-center gap-1 text-sky-700 hover:underline dark:text-sky-400"
														>
															<Fingerprint className="h-3.5 w-3.5" />
															{m.CREDENTIAL_SHOW_EVERY_EVENT}
														</button>
													</div>
												) : (
													<p className="mt-1 text-xs text-stone-500 dark:text-stone-400">{m.CREDENTIAL_NO_FINGERPRINT}</p>
												)}
											</li>
										);
									})}
								</ul>
							) : (
								<p className="text-sm text-stone-500 dark:text-stone-400">
									{e.kinds.length ? `${e.kinds.map(kindLabel).join(", ")} — no values recorded for this event.` : "No values recorded."}
								</p>
							)}
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.CREDENTIAL_NOTHING_KEPT_NOTE}</p>
						</Section>

						{e.sessionId ? (
							<Section title="Same session">
								<MiniList rows={detail.session} onOpen={onOpen} />
							</Section>
						) : null}

						{e.userName ? (
							<Section title={`${e.userName}'s other events (90 days)`}>
								<MiniList rows={detail.person} onOpen={onOpen} />
							</Section>
						) : null}
					</div>
				)}
			</SheetContent>
		</Sheet>
	);
}
