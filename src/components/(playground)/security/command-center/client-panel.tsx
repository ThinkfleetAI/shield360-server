"use client";

import Link from "next/link";
import { Badge } from "@/components/base/badges/badges";
import { Note, SubHeading } from "@/components/(playground)/command-center/frame/parts";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import getMessage from "@/constants/messages";
import { TACTICS } from "@/lib/platform/analyst/case-investigation/attack-story/mitre";
import type { SccClient } from "@/lib/platform/security-command/shared";
import { WAF_EVENTS_PATH } from "@/lib/security/waf-rasp-links";
import { formatDateTime } from "@/utils/date";
import EntityRisk from "@/components/(playground)/security/automation/entity-risk";
import { ClientActions, TtlPicker, type RespondProps } from "./respond";

// SHIELD: Security command center — one Edge client in a side panel: who it
// is (kind, network), what it reached, how Edge answered, its MITRE tactic,
// and the actions. The full event list opens on Security's WAF events,
// filtered to the client. Nothing here leaves the Security workspace.

export default function ClientPanel({ client, onClose, props }: { client: SccClient | null; onClose: () => void; props: RespondProps }) {
	const m = getMessage();
	const c = client;
	return (
		<Sheet open={!!c} onOpenChange={(open) => (!open ? onClose() : undefined)}>
			<SheetContent className="w-full overflow-y-auto sm:max-w-md">
				{c ? (
					<div className="flex flex-col gap-4">
						<SheetHeader>
							<SheetTitle className="font-mono text-base">{c.client}</SheetTitle>
							<SheetDescription>{m.SCC_PANEL_SUBTITLE(m.SCC_CLIENT_KINDS[c.kind] ?? c.kind, c.network, c.masked)}</SheetDescription>
						</SheetHeader>
						<dl className="grid grid-cols-3 gap-2">
							{[
								[m.SCC_PANEL_EVENTS, c.events],
								[m.SCC_DECISION_LABELS.blocked, c.blocked],
								[m.SCC_DECISION_LABELS.monitored, c.monitored],
							].map(([label, value]) => (
								<div key={String(label)} className="rounded-lg bg-bg-secondary p-2">
									<dt className="text-[11px] text-tertiary">{label}</dt>
									<dd className="text-lg font-semibold tabular-nums text-text-primary">{Number(value).toLocaleString()}</dd>
								</div>
							))}
						</dl>
						{/* SHIELD: risk scoring — the client network's score and why. */}
						<EntityRisk type="client_network" value={c.network || c.client} />
						{c.active ? <Badge type="pill-color" size="md" color={c.active.outcome === "blocked" ? "error" : "warning"}>{m.SCC_IN_FORCE(m.SCC_OUTCOME_LABELS[c.active.outcome], c.active.expiresAt ? formatDateTime(c.active.expiresAt) : "")}</Badge> : null}
						<div className="flex flex-col gap-1">
							<SubHeading>{m.SCC_PANEL_TACTIC}</SubHeading>
							<Note>{c.tactic ? `${TACTICS[c.tactic]} (${c.tactic})` : m.SCC_PANEL_NO_TACTIC}</Note>
						</div>
						<div className="flex flex-col gap-1">
							<SubHeading>{m.SCC_PANEL_SEEN}</SubHeading>
							<Note>{m.SCC_PANEL_SEEN_LINE(c.first ? formatDateTime(c.first) : "", c.last ? formatDateTime(c.last) : "")}</Note>
						</div>
						{[
							[m.SCC_PANEL_ATTACKS, [...c.attacks, ...c.categories.filter((x) => x !== "waf").map((x) => m.SCC_CATEGORY_LABELS[x] ?? x)]],
							[m.SCC_PANEL_ROUTES, c.routes],
							[m.SCC_PANEL_APPS, c.apps],
						].map(([label, values]) => (
							<div key={String(label)} className="flex flex-col gap-1">
								<SubHeading>{label as string}</SubHeading>
								{(values as string[]).length ? (
									<ul className="flex flex-wrap gap-1">
										{(values as string[]).map((v) => (
											<li key={v}>
												<Badge type="color" size="sm" color="gray">
													{v}
												</Badge>
											</li>
										))}
									</ul>
								) : (
									<Note>{m.SCC_PANEL_NONE}</Note>
								)}
							</div>
						))}
						{props.can.act ? <TtlPicker ttl={props.ttl} onTtl={props.onTtl} /> : null}
						<ClientActions client={c} actions={props.actions} can={props.can} ttl={props.ttl} />
						<Link href={`${WAF_EVENTS_PATH}?${new URLSearchParams({ client: c.client, window: "24h" }).toString()}`} className="text-xs font-medium text-brand-secondary hover:underline">
							{m.SCC_PANEL_EVENTS_LINK}
						</Link>
					</div>
				) : null}
			</SheetContent>
		</Sheet>
	);
}
