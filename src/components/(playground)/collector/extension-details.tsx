"use client";

/**
 * SHIELD: one browser extension, on the Computer page.
 *
 * The extension enrols as a device named `browser:<id>` but sends none of the
 * desktop telemetry the Computer page is built from — only its policy
 * check-ins and the guard decisions it makes on AI sites. So instead of a
 * page of zeros this shows what it does send: whether it is checking in, the
 * enforcement it is handed, and the decisions it reported in the range.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Puzzle } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Filter from "@/components/(playground)/filter";
import { Panel, Tile } from "@/components/(playground)/compliance/parts";
import { clientLabel } from "@/components/(playground)/compliance/labels";
import { Failed, Loading } from "@/components/(playground)/alerts/parts";
import { personHref } from "@/lib/visibility/subject-links";
import { Badge } from "@/components/ui/badge";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import { browserOf, checkInState, extensionVersionOf } from "@/lib/platform/collector/browser-device";
import type { ExtensionDeviceReport, ExtensionOutcome } from "@/lib/platform/collector/extension-device";
import { POLICY_LINKS, VIOLATIONS_PATH } from "@/lib/platform/collector/policy-links";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import { formatDateTime } from "@/utils/date";

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

const LINK = "text-xs text-sky-700 underline underline-offset-2 dark:text-sky-400";

/** The Violations feed narrowed to the browser extension. */
export const EXTENSION_VIOLATIONS_HREF = `${VIOLATIONS_PATH}?channel=browser_extension`;
export const DATA_PROTECTION_HREF = "/compliance/data-protection";

const OUTCOMES: { key: ExtensionOutcome; tone: string }[] = [
	{ key: "warned", tone: "text-stone-900 dark:text-stone-100" },
	{ key: "blocked", tone: "text-red-700 dark:text-red-300" },
	{ key: "masked", tone: "text-amber-700 dark:text-amber-300" },
	{ key: "sent_anyway", tone: "text-orange-700 dark:text-orange-300" },
];

type Load =
	| { state: "loading" }
	| { state: "ready"; data: ExtensionDeviceReport }
	| { state: "error"; status: number; message: string };

function Field({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<div className="flex flex-col gap-0.5">
			<dt className="text-xs font-medium text-stone-500 dark:text-stone-400">{label}</dt>
			<dd className="text-sm text-stone-900 dark:text-stone-100">{children}</dd>
		</div>
	);
}

function actionLabel(action: string): string {
	const m = getMessage();
	const labels: Record<string, string> = {
		off: m.COLLECTOR_POLICY_AI_GUARD_OFF,
		warn: m.COLLECTOR_POLICY_AI_GUARD_WARN,
		mask: m.COLLECTOR_POLICY_AI_GUARD_MASK,
		block: m.COLLECTOR_POLICY_AI_GUARD_BLOCK,
		allow: m.COLLECTOR_POLICY_AI_TOOL_ALLOW,
	};
	return labels[action] || action;
}

function Status({ device }: { device: ExtensionDeviceReport["device"] }) {
	const m = getMessage();
	const checkIn = checkInState(device.lastSeenAt);
	const revoked = !!device.revokedAt;
	const badge = revoked ? (
		<Badge variant="outline" className="border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
			{m.EXTENSION_DEVICE_REVOKED}
		</Badge>
	) : checkIn.state === "checking_in" ? (
		<Badge variant="outline" className="border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">
			{m.EXTENSION_DEVICE_CHECKING_IN}
		</Badge>
	) : (
		<Badge variant="outline" className="border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
			{checkIn.state === "stale" ? m.EXTENSION_DEVICE_STALE(checkIn.hours) : m.EXTENSION_DEVICE_NEVER}
		</Badge>
	);
	return (
		<Panel title={m.EXTENSION_DEVICE_SECTION_STATUS} actions={<span data-testid="extension-check-in">{badge}</span>}>
			<dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
				<Field label={m.EXTENSION_DEVICE_USER}>
					{device.username ? (
						<Link href={personHref(device.username)} className="hover:underline">
							{device.username}
						</Link>
					) : (
						<span className="text-stone-500 dark:text-stone-400">{m.EXTENSION_DEVICE_USER_NONE}</span>
					)}
				</Field>
				<Field label={m.EXTENSION_DEVICE_BROWSER}>{m.EXTENSION_DEVICE_BROWSER_LABELS[browserOf(device.osType)]}</Field>
				<Field label={m.EXTENSION_DEVICE_VERSION}>{extensionVersionOf(device.collectorVersion) || "—"}</Field>
				<Field label={m.EXTENSION_DEVICE_ENROLLED}>{formatDateTime(device.enrolledAt)}</Field>
				<Field label={m.EXTENSION_DEVICE_LAST_CHECK_IN}>{formatDateTime(device.lastSeenAt, undefined, m.EXTENSION_DEVICE_NEVER)}</Field>
			</dl>
			{revoked ? (
				<p className="mt-3 text-xs text-red-700 dark:text-red-300">{m.EXTENSION_DEVICE_REVOKED_HELP(formatDateTime(device.revokedAt))}</p>
			) : checkIn.state === "stale" ? (
				<p className="mt-3 text-xs text-amber-800 dark:text-amber-300">{m.EXTENSION_DEVICE_STALE_HELP}</p>
			) : null}
		</Panel>
	);
}

function Policy({ policy }: { policy: ExtensionDeviceReport["policy"] }) {
	const m = getMessage();
	const link = (
		<Link href={POLICY_LINKS.sensitiveData} className={LINK}>
			{m.EXTENSION_DEVICE_POLICY_LINK}
		</Link>
	);
	if (!policy) {
		return (
			<Panel title={m.EXTENSION_DEVICE_SECTION_POLICY} actions={link}>
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.EXTENSION_DEVICE_POLICY_UNAVAILABLE}</p>
			</Panel>
		);
	}
	const kinds = Object.entries(policy.sensitiveKinds);
	const tools = Object.entries(policy.aiTools);
	return (
		<Panel title={m.EXTENSION_DEVICE_SECTION_POLICY} actions={link}>
			<dl className="grid gap-4 md:grid-cols-2">
				<Field label={m.EXTENSION_DEVICE_POLICY_SENSITIVE}>
					{actionLabel(policy.sensitiveDefault)}
					{kinds.length ? (
						<span className="block text-xs text-stone-500 dark:text-stone-400">
							{m.EXTENSION_DEVICE_POLICY_KINDS}:{" "}
							{kinds.map(([kind, action]) => `${m.COLLECTOR_POLICY_AI_KIND_LABELS[kind] || kind} (${actionLabel(action as string)})`).join(", ")}
						</span>
					) : null}
				</Field>
				<Field label={m.EXTENSION_DEVICE_POLICY_WARN_OVERRIDE}>
					{policy.warnOverride ? m.EXTENSION_DEVICE_POLICY_WARN_OVERRIDE_ON : m.EXTENSION_DEVICE_POLICY_WARN_OVERRIDE_OFF}
				</Field>
				<Field label={m.EXTENSION_DEVICE_POLICY_TOOLS_DEFAULT}>{actionLabel(policy.aiToolsDefault)}</Field>
				<Field label={m.EXTENSION_DEVICE_POLICY_TOOLS}>
					{tools.length
						? tools.map(([vendor, action]) => `${m.COLLECTOR_POLICY_AI_VENDOR_LABELS[vendor] || vendor} (${actionLabel(action)})`).join(", ")
						: m.EXTENSION_DEVICE_POLICY_TOOLS_NONE}
				</Field>
			</dl>
		</Panel>
	);
}

function Decisions({ decisions }: { decisions: ExtensionDeviceReport["decisions"] }) {
	const m = getMessage();
	const links = (
		<span className="flex flex-wrap items-center gap-3">
			<Link href={EXTENSION_VIOLATIONS_HREF} className={LINK}>
				{m.EXTENSION_DEVICE_VIOLATIONS_LINK}
			</Link>
			<Link href={DATA_PROTECTION_HREF} className={LINK}>
				{m.EXTENSION_DEVICE_DATA_PROTECTION_LINK}
			</Link>
		</span>
	);
	if (!decisions) {
		return (
			<Panel title={m.EXTENSION_DEVICE_SECTION_DECISIONS} actions={links}>
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.EXTENSION_DEVICE_DECISIONS_UNAVAILABLE}</p>
			</Panel>
		);
	}
	return (
		<Panel title={m.EXTENSION_DEVICE_SECTION_DECISIONS} actions={links}>
			<div className="flex flex-col gap-4">
				<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
					<Tile label={m.EXTENSION_DEVICE_DECISIONS_TOTAL} value={decisions.total} />
					{OUTCOMES.map(({ key, tone }) => (
						<Tile key={key} label={m.UNIFIED_VIOLATIONS_OUTCOME_LABELS[key]} value={decisions.byOutcome[key]} tone={tone} />
					))}
				</div>
				{decisions.total === 0 ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.EXTENSION_DEVICE_DECISIONS_EMPTY}</p>
				) : (
					<>
						<table className="w-full text-sm">
							<thead>
								<tr className="border-b border-stone-200 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
									<th className="py-2 text-left font-medium">{m.EXTENSION_DEVICE_DECISIONS_COL_SITE}</th>
									<th className="py-2 text-right font-medium">{m.EXTENSION_DEVICE_DECISIONS_TOTAL}</th>
									{OUTCOMES.map(({ key }) => (
										<th key={key} className="py-2 text-right font-medium">
											{m.UNIFIED_VIOLATIONS_OUTCOME_LABELS[key]}
										</th>
									))}
								</tr>
							</thead>
							<tbody>
								{decisions.byClient.map((row) => (
									<tr key={row.client} className="border-b border-stone-100 last:border-0 dark:border-stone-800/60">
										<td className="py-2 text-stone-900 dark:text-stone-100">{clientLabel(row.client)}</td>
										<td className="py-2 text-right tabular-nums">{row.total.toLocaleString()}</td>
										{OUTCOMES.map(({ key }) => (
											<td key={key} className="py-2 text-right tabular-nums text-stone-600 dark:text-stone-300">
												{row.byOutcome[key].toLocaleString()}
											</td>
										))}
									</tr>
								))}
							</tbody>
						</table>
						{decisions.lastAt ? (
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.EXTENSION_DEVICE_DECISIONS_LAST(formatDateTime(decisions.lastAt))}</p>
						) : null}
					</>
				)}
			</div>
		</Panel>
	);
}

export default function ExtensionDetails({ host }: { host: string }) {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const [load, setLoad] = useState<Load>({ state: "loading" });
	const latest = useRef(0);

	const fetchNow = useCallback(() => {
		if (!host || !filter.timeLimit.start || !filter.timeLimit.end || pingStatus !== "success") return;
		const id = ++latest.current;
		setLoad({ state: "loading" });
		fetch("/api/visibility/extension", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ ...getFilterParamsForDashboard(filter), host }),
		})
			.then(async (response) => {
				const json = (await response.json().catch(() => ({}))) as { data?: ExtensionDeviceReport; err?: string };
				if (id !== latest.current) return;
				if (!response.ok || !json.data) {
					setLoad({ state: "error", status: response.status, message: json.err || m.EXTENSION_DEVICE_LOAD_FAILED });
				} else setLoad({ state: "ready", data: json.data });
			})
			.catch(() => id === latest.current && setLoad({ state: "error", status: 0, message: m.EXTENSION_DEVICE_LOAD_FAILED }));
	}, [host, filter, pingStatus, m.EXTENSION_DEVICE_LOAD_FAILED]);

	useEffect(() => fetchNow(), [fetchNow]);

	let body: React.ReactNode;
	if (load.state === "loading") body = <Loading />;
	else if (load.state === "error") {
		// An unknown device or a malformed name is not worth retrying.
		body =
			load.status === 404 || load.status === 400 ? (
				<p className="rounded-lg border border-stone-200 bg-white p-4 text-sm text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300">
					{load.message}
				</p>
			) : (
				<Failed message={load.message} onRetry={fetchNow} />
			);
	} else {
		body = (
			<>
				<Status device={load.data.device} />
				<Policy policy={load.data.policy} />
				<Decisions decisions={load.data.decisions} />
			</>
		);
	}

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.EXTENSION_DEVICE_EYEBROW}
				title={host || m.EXTENSION_DEVICE_EYEBROW}
				icon={<Puzzle className="h-4 w-4" />}
				tone={HEADER_TONE}
				actions={
					<Link
						href="/visibility"
						className="inline-flex items-center gap-1 text-xs text-stone-600 hover:underline dark:text-stone-300"
					>
						<ArrowLeft className="h-3.5 w-3.5" />
						{m.VISIBILITY_PERSON_BACK}
					</Link>
				}
			/>
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
				<p className="max-w-3xl text-xs text-stone-500 dark:text-stone-400">{m.EXTENSION_DEVICE_EXPLAINER}</p>
				<Filter />
			</div>
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">{body}</div>
		</div>
	);
}
