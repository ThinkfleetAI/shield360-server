"use client";

/**
 * Costs → API keys.
 *
 * What each API key spent, and who and what used it. This is how an app that
 * calls a vendor directly gets its bill attributed: the vendor says which key
 * spent the money, and the machines say which key each process uses. Nothing
 * has to be installed in the app, and no key is ever shown in full.
 */

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, KeyRound } from "lucide-react";
import IntermediateState from "@/components/(playground)/intermediate-state";
import EntityLink from "@/components/(playground)/collector/entity-link";
import { Panel, ValueTile } from "@/components/(playground)/compliance/parts";
import KeyHygiene from "@/components/(playground)/costs/key-hygiene";
import getMessage from "@/constants/messages";

// SHIELD: page standard — every word on this tab comes from the messages file.
const m = getMessage();
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import type { AttributedKey, KeyAttribution, KeyUse } from "@/lib/platform/spend/attribution";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import { formatDateTime } from "@/utils/date";
import { keyDisplay } from "@/utils/key-hint";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

function money(value: number): string {
	if (value > 0 && value < 0.01) return "<$0.01";
	return `$${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Who and what was seen using a key — people first, then where. */
function Uses({ uses }: { uses: KeyUse[] }) {
	const people = Array.from(new Set(uses.map((u) => u.userName).filter(Boolean)));
	const computers = Array.from(new Set(uses.map((u) => u.hostName).filter(Boolean)));
	const processes = Array.from(new Set(uses.map((u) => u.process).filter(Boolean)));
	return (
		<div className="space-y-0.5">
			<div className="flex flex-wrap gap-x-2">
				{people.map((p) => (
					<EntityLink key={p} kind="person" name={p} />
				))}
			</div>
			<div className="text-xs text-stone-500 dark:text-stone-400">
				{computers.map((c, i) => (
					<span key={c}>
						{i ? ", " : ""}
						<EntityLink kind="computer" name={c} />
					</span>
				))}
				{processes.length ? ` · ${processes.join(", ")}` : ""}
			</div>
		</div>
	);
}

function Attribution({ k }: { k: AttributedKey }) {
	if (k.attribution === "observed") return <Uses uses={k.uses} />;
	if (k.attribution === "vendor") {
		return (
			<div>
				<span className="text-stone-800 dark:text-stone-200">{k.ownerEmail}</span>
				<div className="text-xs text-stone-500 dark:text-stone-400">{m.API_KEYS_UI_OWNER_ONLY}</div>
			</div>
		);
	}
	return (
		<span className="text-stone-500 dark:text-stone-400">
			{m.API_KEYS_UI_UNUSED}
		</span>
	);
}

export default function ApiKeys() {
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<KeyAttribution>();

	const load = useCallback(() => {
		fireRequest({
			body: JSON.stringify(getFilterParamsForDashboard(filter)),
			requestType: "POST",
			url: "/api/costs/keys",
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter]);

	useEffect(() => {
		if (filter.timeLimit.start && filter.timeLimit.end && pingStatus === "success") load();
	}, [filter, load, pingStatus]);

	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	if (error) return <p className="text-sm text-red-600 dark:text-red-400">This could not be loaded.</p>;

	const report = data as KeyAttribution | undefined;
	if (!report) return <IntermediateState type="nodata" />;

	if (!report.connected) {
		return (
			<div className="rounded-lg border border-dashed border-stone-300 p-8 text-center dark:border-stone-700">
				<KeyRound className="mx-auto h-8 w-8 text-stone-400" />
				<p className="mt-2 text-sm font-medium text-stone-900 dark:text-stone-100">{m.API_KEYS_UI_EMPTY}</p>
				<p className="mx-auto mt-1 max-w-xl text-sm text-stone-500 dark:text-stone-400">
					{m.API_KEYS_UI_EMPTY_BEFORE}{" "}
					<Link href="/connectors" className="underline">
						{m.API_KEYS_UI_EMPTY_LINK}
					</Link>
					{m.API_KEYS_UI_EMPTY_AFTER}
				</p>
			</div>
		);
	}

	const share = report.total ? Math.round((report.attributed / report.total) * 100) : 0;

	return (
		<div className="flex flex-col gap-4">
			<div className="grid grid-cols-2 gap-3 md:grid-cols-4">
				<ValueTile href="#keys-per-key" label={m.API_KEYS_UI_TILE_SPEND} value={money(report.total)} hint={m.API_KEYS_UI_TILE_SPEND_HINT} />
				<ValueTile href="#keys-per-key"
					label={m.API_KEYS_UI_TILE_ATTRIBUTED}
					value={`${share}%`}
					hint={m.API_KEYS_UI_TILE_ATTRIBUTED_HINT(money(report.attributed))}
					tone={share > 60 ? "text-emerald-600 dark:text-emerald-400" : undefined}
				/>
				<ValueTile href="#keys-per-key" label={m.API_KEYS_UI_TILE_KEYS} value={String(report.keys.length)} />
				<ValueTile href="#keys-per-key" label={m.API_KEYS_UI_TILE_UNKEYED} value={money(report.unkeyed)} hint={m.API_KEYS_UI_TILE_UNKEYED_HINT} />
			</div>

			<Panel id="keys-per-key" title={m.API_KEYS_UI_PER_KEY}>
				{report.keys.length ? (
					<div className="overflow-x-auto">
						<table className="w-full text-left text-sm">
							<thead className="text-xs text-stone-500 dark:text-stone-400">
								<tr className="border-b border-stone-200 dark:border-stone-800">
									<th className="py-2 pr-3 font-medium">{m.API_KEYS_UI_COL_KEY}</th>
									<th className="py-2 pr-3 font-medium">{m.API_KEYS_UI_COL_USED_BY}</th>
									<th className="py-2 pr-3 font-medium">{m.API_KEYS_UI_COL_WHERE}</th>
									<th className="py-2 pr-3 text-right font-medium">{m.API_KEYS_UI_COL_SPEND}</th>
									<th className="py-2 pr-3 font-medium">{m.API_KEYS_UI_COL_MODELS}</th>
								</tr>
							</thead>
							<tbody className="text-stone-800 dark:text-stone-200">
								{report.keys.map((k) => (
									<tr key={k.keyId} className="border-b border-stone-100 align-top last:border-0 dark:border-stone-800/60">
										<td className="py-2 pr-3">
											{/* SHIELD: the key's name, then a short fingerprint; the vendor's key id is in the tooltip. Never characters of the key. */}
											<div className="font-medium">{keyDisplay(k).primary}</div>
											<div className="text-xs text-stone-500 dark:text-stone-400" title={keyDisplay(k).title}>
												{keyDisplay(k).secondary}
											</div>
										</td>
										<td className="py-2 pr-3">
											<Attribution k={k} />
										</td>
										<td className="py-2 pr-3 text-xs text-stone-600 dark:text-stone-300">
											{k.product}
											{k.project ? <div className="text-stone-500 dark:text-stone-400">{k.project}</div> : null}
										</td>
										<td className="py-2 pr-3 text-right tabular-nums">
											{money(k.amount)}
											<div className="text-xs text-stone-500 dark:text-stone-400">
												{k.days} {k.days === 1 ? "day" : "days"}
											</div>
										</td>
										<td className="py-2 pr-3 text-xs text-stone-600 dark:text-stone-300">{k.models.slice(0, 3).join(", ") || "—"}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				) : (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.API_KEYS_UI_NO_KEY_SPEND}</p>
				)}
				{report.unkeyed ? (
					<p className="mt-3 text-xs text-stone-500 dark:text-stone-400">
						{m.API_KEYS_UI_UNKEYED_NOTE(money(report.unkeyed))}
					</p>
				) : null}
			</Panel>

			{report.unknownKeys.length ? (
				<Panel title={m.API_KEYS_UI_UNKNOWN_TITLE}>
					<div className="mb-2 flex items-start gap-2 text-sm text-amber-800 dark:text-amber-300">
						<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
						<p>
							{m.API_KEYS_UI_UNKNOWN_NOTE}
						</p>
					</div>
					<ul className="space-y-2 text-sm">
						{report.unknownKeys.map((k) => (
							<li key={`${k.provider}:${k.variable}:${k.token}`} className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 pb-2 last:border-0 dark:border-stone-800/60">
								<div>
									<span className="capitalize text-stone-800 dark:text-stone-200">{k.provider}</span>{" "}
									<span className="text-xs text-stone-500 dark:text-stone-400" title={getMessage().API_KEY_FINGERPRINT_TITLE}>
										{keyDisplay({ token: k.token }).secondary}
									</span>
									{k.variable ? <span className="ml-1 text-xs text-stone-500 dark:text-stone-400">({k.variable})</span> : null}
								</div>
								<Uses uses={k.uses} />
								<span className="text-xs text-stone-500 dark:text-stone-400">
									{m.API_KEYS_UI_LAST_SEEN(formatDateTime(k.uses[0]?.lastSeen))}
								</span>
							</li>
						))}
					</ul>
				</Panel>
			) : null}

			<KeyHygiene />

			<p className="text-xs text-stone-500 dark:text-stone-400">
				{getMessage().API_KEYS_MATCH_NOTE}
			</p>
		</div>
	);
}
