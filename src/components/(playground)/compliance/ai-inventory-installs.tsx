"use client";

/**
 * SHIELD: AI software inventory — the computers and people an asset is
 * installed or configured for, as each collector's latest AI software scan
 * reported it.
 */

import EntityLink from "@/components/(playground)/collector/entity-link";
import getMessage from "@/constants/messages";
import type { AssetInstall } from "@/lib/platform/governance/inventory/types";
import { formatDateTime } from "@/utils/date";

const MAX_LISTED = 200;

function where(install: AssetInstall): string {
	const m = getMessage();
	const parts = [
		// SHIELD: a runtime that runs agent sandboxes is not a model runtime.
		install.sandboxes !== undefined ? m.INVENTORY_INSTALLS_SANDBOX_RUNTIME : m.INVENTORY_INSTALLS_KIND_LABELS[install.kind] || install.kind,
		install.client ? m.INVENTORY_INSTALLS_IN(install.client) : "",
		install.path || "",
		install.target ? `${install.target}${install.transport ? ` (${install.transport})` : ""}` : "",
		install.models?.length ? m.INVENTORY_INSTALLS_MODELS(install.models.join(", ")) : "",
		// SHIELD: the AI signatures found inside the app.
		install.evidence?.length ? m.INVENTORY_INSTALLS_EVIDENCE(install.evidence.join(", ")) : "",
		// SHIELD: agent sandboxes running under it (NVIDIA OpenShell).
		install.sandboxes !== undefined ? m.INVENTORY_INSTALLS_SANDBOXES(install.sandboxes) : "",
	];
	return parts.filter(Boolean).join(" · ");
}

export default function AiInventoryInstalls({ installs, names }: { installs: AssetInstall[] | undefined; names?: Record<string, string> }) {
	const m = getMessage();
	const rows = installs || [];
	if (!rows.length) return <p className="text-sm text-stone-500 dark:text-stone-400">{m.INVENTORY_INSTALLS_EMPTY}</p>;
	return (
		<div className="space-y-2">
			<div className="overflow-x-auto">
				<table className="w-full text-left text-sm">
					<thead className="text-xs text-stone-500 dark:text-stone-400">
						<tr className="border-b border-stone-200 dark:border-stone-800">
							<th className="py-2 pr-3 font-medium">{m.INVENTORY_INSTALLS_COMPUTER}</th>
							<th className="py-2 pr-3 font-medium">{m.INVENTORY_INSTALLS_PERSON}</th>
							<th className="py-2 pr-3 font-medium">{m.INVENTORY_INSTALLS_VERSION}</th>
							<th className="py-2 pr-3 font-medium">{m.INVENTORY_INSTALLS_WHERE}</th>
							<th className="py-2 pr-3 font-medium">{m.INVENTORY_INSTALLS_LAST_SEEN}</th>
						</tr>
					</thead>
					<tbody className="text-stone-800 dark:text-stone-200">
						{rows.slice(0, MAX_LISTED).map((install, i) => (
							<tr key={`${install.host}-${install.user}-${install.client}-${install.identifier}-${i}`} className="border-b border-stone-100 align-top last:border-0 dark:border-stone-800/60">
								<td className="py-2 pr-3">{install.host ? <EntityLink kind="computer" name={install.host} /> : "—"}</td>
								<td className="py-2 pr-3">{install.user ? <EntityLink kind="person" name={install.user} label={names?.[install.user]} /> : "—"}</td>
								<td className="py-2 pr-3 tabular-nums">{install.version || "—"}</td>
								<td className="max-w-md wrap-break-word py-2 pr-3 text-xs text-stone-600 dark:text-stone-400">{where(install)}</td>
								<td className="whitespace-nowrap py-2 pr-3 tabular-nums">{formatDateTime(install.lastSeen, { dateStyle: "medium" })}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
			{rows.length > MAX_LISTED ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_AND_MORE(rows.length - MAX_LISTED)}</p> : null}
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_INSTALLS_NOTE}</p>
		</div>
	);
}
