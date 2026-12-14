"use client";

/**
 * One person's collection, narrowed below the organisation's policy. Only the
 * organisation's level and those under it are offered: there is no control
 * here that could raise a person above it, and the server refuses one anyway.
 */

import { useEffect, useState } from "react";
import { Loader2, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type Dimension = "browsing" | "network" | "contentCapture" | "aiSoftware";
type Levels = Record<Dimension, string>;
type View = {
	user: string;
	organisation: Levels;
	override: Partial<Levels>;
	effective: Levels;
	allowed: Record<Dimension, string[]>;
};

const DIMENSIONS: Dimension[] = ["browsing", "network", "contentCapture", "aiSoftware"];
const TOAST_ID = "person-collection";
const FOLLOW = "";

function labels(m: ReturnType<typeof getMessage>): Record<Dimension, { title: string; levels: Record<string, string> }> {
	return {
		browsing: {
			title: m.COLLECTOR_POLICY_BROWSING_LABEL,
			levels: {
				off: m.COLLECTOR_POLICY_BROWSING_OFF,
				domains: m.COLLECTOR_POLICY_BROWSING_DOMAINS,
				full: m.COLLECTOR_POLICY_BROWSING_FULL,
			},
		},
		network: {
			title: m.COLLECTOR_PERSON_NETWORK_LABEL,
			levels: {
				off: m.COLLECTOR_PERSON_NETWORK_OFF,
				connections: m.COLLECTOR_PERSON_NETWORK_CONNECTIONS,
				fingerprints: m.COLLECTOR_PERSON_NETWORK_FINGERPRINTS,
			},
		},
		contentCapture: {
			title: m.COLLECTOR_POLICY_CONTENT_CAPTURE_LABEL,
			levels: {
				minimal: m.COLLECTOR_POLICY_CONTENT_CAPTURE_MINIMAL,
				metadata_only: m.COLLECTOR_POLICY_CONTENT_CAPTURE_METADATA,
				full: m.COLLECTOR_POLICY_CONTENT_CAPTURE_FULL,
			},
		},
		// SHIELD: AI software inventory.
		aiSoftware: {
			title: m.COLLECTOR_PERSON_AI_SOFTWARE_LABEL,
			levels: {
				off: m.COLLECTOR_PERSON_AI_SOFTWARE_OFF,
				on: m.COLLECTOR_PERSON_AI_SOFTWARE_ON,
			},
		},
	};
}

function url(user: string) {
	return `/api/collector/people/collection?user=${encodeURIComponent(user)}`;
}

export default function PersonCollection({ userName }: { userName: string }) {
	const m = getMessage();
	const text = labels(m);
	const [draft, setDraft] = useState<Partial<Levels>>({});
	const view = useFetchWrapper<View>();
	const save = useFetchWrapper<View>();

	useEffect(() => {
		if (!userName) return;
		view.fireRequest({ requestType: "GET", url: url(userName) });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [userName]);

	useEffect(() => {
		if (view.data) setDraft(view.data.override || {});
	}, [view.data]);

	const reload = () => view.fireRequest({ requestType: "GET", url: url(userName) });

	const handleSave = () => {
		toast.loading(m.SAVING, { id: TOAST_ID });
		save.fireRequest({
			requestType: "PUT",
			url: "/api/collector/people/collection",
			body: JSON.stringify({ user: userName, ...draft }),
			successCb: () => {
				toast.success(m.COLLECTOR_PERSON_SAVED, { id: TOAST_ID });
				reload();
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED, { id: TOAST_ID }),
		});
	};

	const handleReset = () => {
		toast.loading(m.SAVING, { id: TOAST_ID });
		save.fireRequest({
			requestType: "DELETE",
			url: url(userName),
			successCb: () => {
				toast.success(m.COLLECTOR_PERSON_SAVED, { id: TOAST_ID });
				reload();
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED, { id: TOAST_ID }),
		});
	};

	if (view.isLoading && !view.data) {
		return <div className="h-32 w-full animate-pulse rounded-lg bg-stone-100 dark:bg-stone-900" />;
	}
	if (!view.data) {
		return view.error ? (
			<p className="rounded-lg border border-stone-200 p-4 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
				{m.COLLECTOR_PERSON_LOAD_FAILED}
			</p>
		) : null;
	}

	const data = view.data;
	const changed = DIMENSIONS.some((d) => (draft[d] || FOLLOW) !== (data.override?.[d] || FOLLOW));
	const hasOverride = DIMENSIONS.some((d) => data.override?.[d]);

	return (
		<div className="rounded-lg border border-stone-200 p-4 dark:border-stone-800">
			<div className="flex items-start gap-2">
				<SlidersHorizontal className="mt-0.5 size-3.5 text-stone-500 dark:text-stone-400" />
				<div className="space-y-0.5">
					<Label>{m.COLLECTOR_PERSON_TITLE}</Label>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.COLLECTOR_PERSON_DESCRIPTION}</p>
				</div>
			</div>

			<div className="mt-3 divide-y divide-stone-200 dark:divide-stone-800">
				{DIMENSIONS.map((dimension) => {
					const allowed = data.allowed?.[dimension] || [];
					// A platform that predates a dimension does not list it.
					if (!data.organisation[dimension]) return null;
					const org = data.organisation[dimension];
					// Only one level at the organisation's lowest: nothing to narrow.
					const nothing = allowed.length <= 1;
					const id = `person-collection-${dimension}`;
					return (
						<div key={dimension} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
							<div className="space-y-0.5">
								<Label htmlFor={id} className="text-xs">
									{text[dimension].title}
								</Label>
								<p className="text-xs text-stone-500 dark:text-stone-400">
									{m.COLLECTOR_PERSON_ORG_LEVEL}: {text[dimension].levels[org] || org} · {m.COLLECTOR_PERSON_EFFECTIVE}:{" "}
									{text[dimension].levels[data.effective[dimension]] || data.effective[dimension]}
								</p>
							</div>
							<select
								id={id}
								className="rounded-sm border border-stone-300 bg-transparent px-2 py-1 text-xs disabled:opacity-50 dark:border-stone-700"
								value={draft[dimension] || FOLLOW}
								disabled={nothing || save.isLoading}
								title={nothing ? m.COLLECTOR_PERSON_NOTHING_TO_NARROW : undefined}
								onChange={(e) =>
									setDraft((current) => {
										const next = { ...current };
										if (e.target.value === FOLLOW) delete next[dimension];
										else next[dimension] = e.target.value;
										return next;
									})
								}
							>
								<option value={FOLLOW}>{m.COLLECTOR_PERSON_FOLLOW_ORG}</option>
								{allowed.map((level) => (
									<option key={level} value={level}>
										{text[dimension].levels[level] || level}
									</option>
								))}
							</select>
						</div>
					);
				})}
			</div>

			<div className="mt-3 flex flex-wrap justify-end gap-2">
				<Button size="sm" variant="ghost" onClick={handleReset} disabled={!hasOverride || save.isLoading}>
					{m.COLLECTOR_PERSON_RESET}
				</Button>
				<Button size="sm" onClick={handleSave} disabled={!changed || save.isLoading}>
					{save.isLoading && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
					{m.COLLECTOR_PERSON_SAVE}
				</Button>
			</div>
		</div>
	);
}
