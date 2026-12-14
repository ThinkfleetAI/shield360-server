"use client";

/**
 * SHIELD: enforcement coverage — the Coverage page.
 *
 * Whether the clients that govern AI use are running: per person, a computer
 * (the collector) and a browser (the extension) that call in, and coding-agent
 * hooks on that computer; per device, whether it is reporting, silent past its
 * kind's threshold, or never seen. The model is lib/platform/collector/coverage.ts;
 * this page only shows it.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import EntityLink from "@/components/(playground)/collector/entity-link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import type { CoverageDevice, CoveragePerson, CoverageReport } from "@/lib/platform/collector/coverage";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import { formatDateTime } from "@/utils/date";

const HEADER_TONE =
	"border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300";

const GOOD = "border-emerald-300 text-emerald-700 dark:border-emerald-800 dark:text-emerald-300";
const WARN = "border-amber-300 text-amber-700 dark:border-amber-800 dark:text-amber-300";
const BAD = "border-red-300 text-red-700 dark:border-red-900 dark:text-red-300";
const QUIET = "border-stone-300 text-stone-600 dark:border-stone-700 dark:text-stone-300";

const STATE_STYLE: Record<string, string> = {
	covered: GOOD,
	active: GOOD,
	partial: WARN,
	missing: WARN,
	silent: BAD,
	never: QUIET,
	none: QUIET,
	unknown: QUIET,
};

function StateBadge({ state, label }: { state: string; label: string }) {
	return (
		<Badge variant="outline" className={`w-fit font-normal ${STATE_STYLE[state] || QUIET}`}>
			{label}
		</Badge>
	);
}

const TH = "px-3 py-2 font-medium";
const TD = "px-3 py-2";

function PeopleTable({ people }: { people: CoveragePerson[] }) {
	const m = getMessage();
	return (
		<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
			<table className="w-full text-left text-xs">
				<thead className="bg-stone-50 text-stone-600 dark:bg-stone-900 dark:text-stone-300">
					<tr>
						<th className={TH}>{m.COVERAGE_COL_PERSON}</th>
						<th className={TH}>{m.COVERAGE_COL_STATE}</th>
						<th className={TH}>{m.COVERAGE_COL_MACHINE}</th>
						<th className={TH}>{m.COVERAGE_COL_BROWSER}</th>
						<th className={TH}>{m.COVERAGE_COL_HOOKS}</th>
						<th className={TH}>{m.COVERAGE_COL_GAPS}</th>
						<th className={TH}>{m.COVERAGE_COL_LAST_SEEN}</th>
					</tr>
				</thead>
				<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
					{people.map((person) => (
						<tr key={person.name} className="text-stone-700 dark:text-stone-200">
							<td className={TD}>
								<div className="flex flex-col gap-0.5">
									<EntityLink kind="person" name={person.names[0]} label={person.name} />
									{person.names.length > 1 && <span className="text-[11px] text-stone-500">{person.names.filter((n) => n !== person.name).join(", ")}</span>}
								</div>
							</td>
							<td className={TD}>
								<StateBadge state={person.state} label={m.COVERAGE_PERSON_STATE_LABELS[person.state]} />
							</td>
							<td className={TD}>
								<StateBadge state={person.machine} label={m.COVERAGE_DEVICE_STATE_LABELS[person.machine]} />
							</td>
							<td className={TD}>
								<StateBadge state={person.browser} label={m.COVERAGE_DEVICE_STATE_LABELS[person.browser]} />
							</td>
							<td className={TD}>{person.hooks ? <StateBadge state={person.hooks} label={m.COVERAGE_HOOK_STATE_LABELS[person.hooks]} /> : "—"}</td>
							<td className={TD}>{person.gaps.length ? person.gaps.map((gap) => m.COVERAGE_GAP_LABELS[gap]).join(" · ") : "—"}</td>
							<td className={`${TD} whitespace-nowrap`}>{person.lastSeenAt ? formatDateTime(person.lastSeenAt) : m.COVERAGE_NEVER}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

function DevicesTable({ devices }: { devices: CoverageDevice[] }) {
	const m = getMessage();
	return (
		<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
			<table className="w-full text-left text-xs">
				<thead className="bg-stone-50 text-stone-600 dark:bg-stone-900 dark:text-stone-300">
					<tr>
						<th className={TH}>{m.COVERAGE_COL_DEVICE}</th>
						<th className={TH}>{m.COVERAGE_COL_KIND}</th>
						<th className={TH}>{m.COVERAGE_COL_PERSON}</th>
						<th className={TH}>{m.COVERAGE_COL_STATUS}</th>
						<th className={TH}>{m.COVERAGE_COL_HOOKS}</th>
						<th className={TH}>{m.COVERAGE_COL_VERSION}</th>
						<th className={TH}>{m.COVERAGE_COL_LAST_SEEN}</th>
					</tr>
				</thead>
				<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
					{devices.map((device) => (
						<tr key={device.id} className="text-stone-700 dark:text-stone-200">
							<td className={TD}>{device.kind === "machine" ? <EntityLink kind="computer" name={device.hostname} /> : <span className="font-mono">{device.hostname}</span>}</td>
							<td className={TD}>{m.COVERAGE_KIND_LABELS[device.kind]}</td>
							<td className={TD}>{device.kind === "proxy" ? "—" : <EntityLink kind="person" name={device.username} />}</td>
							<td className={TD}>
								<StateBadge state={device.state} label={m.COVERAGE_DEVICE_STATE_LABELS[device.state]} />
							</td>
							<td className={TD}>
								{device.hooks ? (
									<div className="flex flex-col gap-0.5">
										<StateBadge state={device.hooks} label={m.COVERAGE_HOOK_STATE_LABELS[device.hooks]} />
										{device.hooksMissing.length > 0 && <span className="text-[11px] text-stone-500">{m.COVERAGE_HOOKS_MISSING_FOR(device.hooksMissing.join(", "))}</span>}
									</div>
								) : (
									"—"
								)}
							</td>
							<td className={`${TD} font-mono`}>{device.collectorVersion || "—"}</td>
							<td className={`${TD} whitespace-nowrap`}>{device.lastSeenAt ? formatDateTime(device.lastSeenAt) : m.COVERAGE_NEVER}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

export default function EnforcementCoverage() {
	const m = getMessage();
	const pingStatus = useRootStore(getPingStatus);
	const [data, setData] = useState<CoverageReport | null>(null);
	const [state, setState] = useState<"loading" | "ready" | "error">("loading");
	const [gapsOnly, setGapsOnly] = useState(true);

	const load = useCallback(async () => {
		setState("loading");
		try {
			const res = await fetch("/api/visibility/coverage", { cache: "no-store" });
			const body = await res.json().catch(() => ({}));
			if (!res.ok || !body?.data) throw new Error(body?.err || "failed");
			setData(body.data as CoverageReport);
			setState("ready");
		} catch {
			setState("error");
		}
	}, []);

	// The ping refreshes when the organisation or project changes, so the page follows it.
	useEffect(() => {
		if (pingStatus === "success") load();
	}, [load, pingStatus]);

	const people = useMemo(() => (data?.people ?? []).filter((p) => !gapsOnly || p.state !== "covered"), [data, gapsOnly]);
	const devices = useMemo(() => (data?.devices ?? []).filter((d) => !gapsOnly || d.state !== "active" || d.hooks === "missing"), [data, gapsOnly]);
	const totalPeople = data ? Object.values(data.summary.people).reduce((a, b) => a + b, 0) : 0;

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.COVERAGE_EYEBROW}
				title={m.COVERAGE_TITLE}
				description={m.COVERAGE_DESCRIPTION}
				icon={<ShieldCheck className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
				<div role="group" aria-label={m.COVERAGE_SCOPE_LABEL} className="inline-flex overflow-hidden rounded-md border border-stone-200 dark:border-stone-700">
					{[
						{ value: true, label: m.COVERAGE_GAPS_ONLY },
						{ value: false, label: m.COVERAGE_EVERYONE },
					].map((option) => (
						<button
							key={String(option.value)}
							type="button"
							aria-pressed={gapsOnly === option.value}
							onClick={() => setGapsOnly(option.value)}
							disabled={!data}
							className={`h-7 px-3 text-xs disabled:opacity-50 ${gapsOnly === option.value ? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900" : "bg-white text-stone-600 hover:bg-stone-50 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800"}`}
						>
							{option.label}
						</button>
					))}
				</div>
			</div>

			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				{state === "error" ? (
					<div role="alert" className="flex items-center gap-3 rounded-md border border-red-200 p-4 text-sm text-red-700 dark:border-red-900 dark:text-red-300">
						{m.COVERAGE_ERROR}
						<Button size="sm" variant="outline" onClick={load}>
							{m.COVERAGE_RETRY}
						</Button>
					</div>
				) : state === "loading" && !data ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.COVERAGE_LOADING}</p>
				) : !data?.devices.length ? (
					<div className="flex flex-col items-center gap-3 rounded-md border border-dashed border-stone-300 p-6 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">
						{m.COVERAGE_EMPTY}
						<Link href="/settings/collection" className="text-xs text-stone-700 hover:underline dark:text-stone-200">
							{m.COVERAGE_EMPTY_ACTION}
						</Link>
					</div>
				) : (
					<>
						<div className="flex flex-col gap-1 text-sm text-stone-700 dark:text-stone-200">
							<p>{m.COVERAGE_SUMMARY_PEOPLE(data.summary.people.covered, totalPeople)}</p>
							{data.summary.hooksMissing > 0 && <p>{m.COVERAGE_SUMMARY_HOOKS(data.summary.hooksMissing)}</p>}
						</div>
						<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
							{(["machine", "browser", "proxy", "ide"] as const).map((kind) => (
								<div key={kind} className="rounded-md border border-stone-200 px-3 py-2 text-xs dark:border-stone-800">
									<div className="font-medium text-stone-900 dark:text-stone-100">{m.COVERAGE_KIND_LABELS[kind]}</div>
									<div className="mt-1 flex flex-wrap gap-2 text-stone-600 dark:text-stone-300">
										{(["active", "silent", "never"] as const).map((s) => (
											<span key={s}>
												{m.COVERAGE_DEVICE_STATE_LABELS[s]}: <span className="tabular-nums">{data.summary.devices[kind][s].toLocaleString()}</span>
											</span>
										))}
									</div>
								</div>
							))}
						</div>

						<section className="flex flex-col gap-2">
							<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.COVERAGE_PEOPLE_HEADING}</h2>
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.COVERAGE_PEOPLE_HINT}</p>
							{people.length ? (
								<PeopleTable people={people} />
							) : gapsOnly && totalPeople > 0 ? (
								<p className="rounded-md border border-dashed border-stone-300 p-4 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">{m.COVERAGE_EMPTY_GAPS}</p>
							) : (
								<p className="text-sm text-stone-500 dark:text-stone-400">—</p>
							)}
						</section>

						{devices.length > 0 && (
							<section className="flex flex-col gap-2">
								<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.COVERAGE_DEVICES_HEADING}</h2>
								<DevicesTable devices={devices} />
							</section>
						)}
					</>
				)}
			</div>
		</div>
	);
}
