"use client";

// What the organisation's own systems say about this person or computer:
// directory details (Entra ID), device ownership and compliance (Intune), and
// security state (Defender, CrowdStrike, Rapid7, Datadog). Each fact names
// its source.

import { useEffect } from "react";
import Link from "next/link";
import { Building2, ShieldAlert, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { identityTypeLabel } from "@/lib/platform/connectors/identity/descriptors";
import type { DirectoryDeviceView, DirectoryPersonView } from "@/lib/platform/identity/read";
import { formatDateTime } from "@/utils/date";
import getMessage from "@/constants/messages";

/** SHIELD: a source, risk level or compliance state as words, never the raw value a tool reported. */
function sourceLabel(source: string): string {
	const label = identityTypeLabel(source);
	return label !== source ? label : getMessage().DIRECTORY_SOURCE_ALIASES[source.toLowerCase()] || source;
}
const riskLabel = (level: string) => getMessage().DIRECTORY_RISK_LABELS[level.toLowerCase()] || level;
const stateLabel = (state: string) => (state ? getMessage().DIRECTORY_COMPLIANCE_LABELS[state.toLowerCase().replace(/[^a-z]/g, "")] || state : "");
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type View = { person: DirectoryPersonView | null; owner?: DirectoryPersonView | null; devices: DirectoryDeviceView[]; connected: boolean };

const MATCH_LABEL: Record<string, string> = {
	account: "matched by account name",
	name: "matched by name",
	device: "matched through their computer",
	owner: "the computer's owner in Intune",
};

const RISK_STYLE: Record<string, string> = {
	critical: "border-red-400 text-red-700 dark:text-red-400",
	high: "border-red-300 text-red-600",
	medium: "border-amber-300 text-amber-700",
	low: "border-emerald-300 text-emerald-700 dark:text-emerald-400",
	none: "border-emerald-300 text-emerald-700 dark:text-emerald-400",
};

function Fact({ label, value }: { label: string; value: string }) {
	if (!value) return null;
	return (
		<div className="flex flex-col">
			<span className="text-[11px] uppercase tracking-wide text-stone-500">{label}</span>
			<span className="text-sm text-stone-900 dark:text-stone-100">{value}</span>
		</div>
	);
}

function PersonFacts({ person, heading }: { person: DirectoryPersonView; heading?: string }) {
	return (
		<div className="flex flex-col gap-3 rounded-md border border-stone-200 p-4 dark:border-stone-800">
			<div className="flex flex-wrap items-center gap-2">
				<Building2 className="h-4 w-4 text-stone-500" />
				<span className="font-medium">{heading ? `${heading}: ` : ""}{person.displayName || person.upn}</span>
				{!person.enabled && <Badge variant="outline" className="border-red-300 text-red-600">account disabled</Badge>}
				<span className="text-xs text-stone-500">
					{sourceLabel(person.source)}
					{MATCH_LABEL[person.match] ? ` · ${MATCH_LABEL[person.match]}` : ""}
				</span>
			</div>
			<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
				<Fact label="Department" value={person.department} />
				<Fact label="Job title" value={person.jobTitle} />
				<Fact label="Manager" value={person.managerName} />
				<Fact label="Office" value={person.office} />
				<Fact label="Sign-in" value={person.upn} />
				<Fact label="Email" value={person.email !== person.upn ? person.email : ""} />
				<Fact label="Employee id" value={person.employeeId} />
			</div>
		</div>
	);
}

export default function DirectoryCard({
	kind,
	name,
	onDisplayName,
}: {
	kind: "person" | "computer";
	name: string;
	/** SHIELD: the person's name in the directory, for the page to head itself with; "" when it has none. */
	onDisplayName?: (displayName: string) => void;
}) {
	const view = useFetchWrapper<View>();
	useEffect(() => {
		if (!name) return;
		view.fireRequest({
			requestType: "POST",
			url: "/api/visibility/directory",
			body: JSON.stringify(kind === "person" ? { userName: name } : { hostName: name }),
			responseDataKey: "data",
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [kind, name]);

	const data = view.data;
	const directoryName = kind === "person" ? data?.person?.displayName || "" : "";
	useEffect(() => {
		onDisplayName?.(directoryName);
	}, [directoryName, onDisplayName]);
	if (!data) return <p className="text-xs text-stone-500">{view.isLoading ? "Loading…" : ""}</p>;
	if (!data.connected) {
		return (
			<p className="rounded-md border border-dashed border-stone-300 p-4 text-sm text-stone-500 dark:border-stone-700">
				Connect Microsoft Entra ID, Intune, Defender, CrowdStrike, Rapid7 or Datadog to see department, manager, device owner and
				security state here.{" "}
				<Link href="/connectors" className="underline underline-offset-2">
					Add a connector
				</Link>
			</p>
		);
	}
	const person = kind === "person" ? data.person : data.owner;
	return (
		<div className="flex flex-col gap-3">
			{person ? (
				<PersonFacts person={person} heading={kind === "computer" ? "Owner" : undefined} />
			) : kind === "person" ? (
				<p className="text-xs text-stone-500">
					Not matched to anyone in the directory. Their account name, sign-in and computer did not identify exactly one person.
				</p>
			) : null}
			{data.devices.length > 0 ? (
				<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
					<table className="w-full text-xs">
						<thead>
							<tr className="border-b border-stone-200 text-left text-stone-500 dark:border-stone-800">
								<th className="px-3 py-2 font-medium">Computer</th>
								<th className="px-3 py-2 font-medium">Source</th>
								<th className="px-3 py-2 font-medium">OS</th>
								<th className="px-3 py-2 font-medium">Owner / last sign-in</th>
								<th className="px-3 py-2 font-medium">Risk</th>
								<th className="px-3 py-2 text-right font-medium">Open alerts</th>
								<th className="px-3 py-2 text-right font-medium">Critical / severe vulns</th>
								<th className="px-3 py-2 font-medium">Compliance</th>
								<th className="px-3 py-2 font-medium">Last seen</th>
							</tr>
						</thead>
						<tbody>
							{data.devices.map((d) => (
								<tr key={`${d.source}:${d.hostName}:${d.serial}`} className="border-b border-stone-100 last:border-0 dark:border-stone-900">
									<td className="px-3 py-1.5 font-medium">{d.hostName}</td>
									<td className="px-3 py-1.5 text-stone-500">{sourceLabel(d.source)}</td>
									<td className="px-3 py-1.5">{[d.os, d.osVersion !== d.os ? d.osVersion : ""].filter(Boolean).join(" ")}</td>
									<td className="px-3 py-1.5">{[d.primaryUser, d.lastUser].filter(Boolean).join(" / ") || "—"}</td>
									<td className="px-3 py-1.5">
										{d.riskLevel ? (
											<Badge variant="outline" className={`gap-1 ${RISK_STYLE[d.riskLevel] || ""}`}>
												{d.riskLevel === "none" || d.riskLevel === "low" ? <ShieldCheck className="h-3 w-3" /> : <ShieldAlert className="h-3 w-3" />}
												{riskLabel(d.riskLevel)}
												{d.riskScore ? ` · ${Math.round(d.riskScore).toLocaleString()}` : ""}
											</Badge>
										) : (
											"—"
										)}
									</td>
									<td className={`px-3 py-1.5 text-right tabular-nums ${d.openAlerts ? "font-semibold text-red-600" : "text-stone-400"}`}>{d.openAlerts}</td>
									<td className="px-3 py-1.5 text-right tabular-nums">
										<span className={d.criticalVulns ? "font-semibold text-red-600" : "text-stone-400"}>{d.criticalVulns}</span>
										{" / "}
										<span className={d.severeVulns ? "text-amber-700" : "text-stone-400"}>{d.severeVulns}</span>
									</td>
									<td className="px-3 py-1.5">{stateLabel(d.compliance || d.health) || "—"}</td>
									<td className="whitespace-nowrap px-3 py-1.5 text-stone-500">{d.lastSeen ? formatDateTime(d.lastSeen) : "—"}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : (
				<p className="text-xs text-stone-500">No security or device-management tool reports {kind === "person" ? "their computers" : "this computer"}.</p>
			)}
		</div>
	);
}
