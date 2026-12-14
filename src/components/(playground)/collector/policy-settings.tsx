"use client";

/**
 * The collection policy every enrolled machine reads. Collectors fetch it with
 * their own token and fail closed, so anything unreachable or unset means they
 * collect only AI usage, code output and application time.
 *
 * SHIELD: central policy — what is enforced (sensitive data, AI tools, coding
 * agents) is edited in Compliance → Policies; see enforcement-summary.tsx.
 * This form sends only the collection levels, and the route keeps every
 * enforcement setting as it is.
 */

import { useEffect, useState } from "react";
import { Boxes, Eye, Loader2, Radar } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { COLLECTOR_POLICY_SAVED_EVENT } from "@/lib/platform/collector/proxy-setup";
import Link from "next/link";

type BrowsingLevel = "off" | "domains" | "full";

type ContentCapture = "minimal" | "metadata_only" | "full";

type Policy = {
	browsing: BrowsingLevel;
	netObserve: boolean;
	fingerprintKeys: boolean;
	contentCapture: ContentCapture;
	// SHIELD: AI software inventory.
	aiSoftware: boolean;
};

const TOAST_ID = "collector-policy";

export default function CollectorPolicySettings() {
	const m = getMessage();
	const [policy, setPolicy] = useState<Policy>({
		browsing: "off",
		netObserve: false,
		fingerprintKeys: false,
		contentCapture: "full",
		aiSoftware: true,
	});

	const { data, error: loadError, fireRequest: load, isLoading } = useFetchWrapper<Policy>();
	const { fireRequest: save, isLoading: isSaving } = useFetchWrapper();

	const reload = () => load({ requestType: "GET", url: "/api/collector/policy" });

	useEffect(() => {
		load({ requestType: "GET", url: "/api/collector/policy" });
	}, [load]);

	useEffect(() => {
		if (data) {
			setPolicy({
				browsing: data.browsing,
				netObserve: data.netObserve,
				fingerprintKeys: data.fingerprintKeys,
				contentCapture: data.contentCapture,
				aiSoftware: data.aiSoftware !== false,
			});
		}
	}, [data]);

	const update = (next: Partial<Policy>) =>
		setPolicy((current) => {
			const merged = { ...current, ...next };
			// Reading process environments only ever follows observing.
			if (!merged.netObserve) merged.fingerprintKeys = false;
			return merged;
		});

	const handleSave = () => {
		toast.loading(m.SAVING, { id: TOAST_ID });
		save({
			requestType: "PUT",
			url: "/api/collector/policy",
			// Only the collection levels: enforcement is edited in Compliance → Policies.
			body: JSON.stringify(policy),
			successCb: () => {
				toast.success(m.COLLECTOR_POLICY_SAVED, { id: TOAST_ID });
				// SHIELD: the AI proxy panel's summary of these settings refreshes.
				window.dispatchEvent(new Event(COLLECTOR_POLICY_SAVED_EVENT));
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED, { id: TOAST_ID }),
		});
	};

	if (isLoading && !data) {
		return (
			<div className="w-full max-w-3xl animate-pulse">
				<div className="h-48 bg-stone-100 dark:bg-stone-900" />
			</div>
		);
	}

	// SHIELD: saving without the stored policy would overwrite it with defaults.
	if (loadError && !data) {
		return (
			<Card className="w-full max-w-3xl">
				<CardContent className="flex items-center justify-between gap-4 py-4">
					<p className="text-sm text-red-600 dark:text-red-400">{m.COLLECTOR_POLICY_LOAD_FAILED}</p>
					<Button size="sm" variant="outline" onClick={reload}>
						{m.COLLECTOR_POLICY_RETRY}
					</Button>
				</CardContent>
			</Card>
		);
	}

	const browsingOptions: { value: BrowsingLevel; label: string }[] = [
		{ value: "off", label: m.COLLECTOR_POLICY_BROWSING_OFF },
		{ value: "domains", label: m.COLLECTOR_POLICY_BROWSING_DOMAINS },
		{ value: "full", label: m.COLLECTOR_POLICY_BROWSING_FULL },
	];

	return (
		<Card className="w-full max-w-3xl">
			<CardHeader className="pb-4">
				<CardTitle className="text-base">{m.COLLECTOR_POLICY_TITLE}</CardTitle>
				<p className="text-sm font-normal text-stone-500 dark:text-stone-400">
					{m.COLLECTOR_POLICY_DESCRIPTION}
				</p>
			</CardHeader>
			<CardContent className="space-y-4">
				<div className="rounded-lg border border-stone-200 p-4 dark:border-stone-700">
					<div className="flex items-start justify-between gap-4">
						<div className="space-y-0.5">
							<Label className="flex items-center gap-2">
								<Eye className="size-3.5" />
								{m.COLLECTOR_POLICY_BROWSING_LABEL}
							</Label>
							<p className="text-xs text-stone-500 dark:text-stone-400">
								{m.COLLECTOR_POLICY_BROWSING_HINT}
							</p>
						</div>
						<div className="flex shrink-0 gap-1">
							{browsingOptions.map((option) => (
								<button
									key={option.value}
									type="button"
									aria-pressed={policy.browsing === option.value}
									onClick={() => update({ browsing: option.value })}
									className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition ${
										policy.browsing === option.value
											? "border-stone-900 bg-stone-100 text-stone-900 dark:border-stone-100 dark:bg-stone-800 dark:text-stone-100"
											: "border-stone-200 text-stone-500 hover:bg-stone-50 dark:border-stone-700 dark:text-stone-400 dark:hover:bg-stone-800"
									}`}
								>
									{option.label}
								</button>
							))}
						</div>
					</div>
				</div>

				<div className="flex items-start justify-between gap-4 rounded-lg border border-stone-200 p-4 dark:border-stone-700">
					<div className="space-y-0.5">
						<Label className="flex items-center gap-2">
							<Radar className="size-3.5" />
							{m.COLLECTOR_POLICY_NETOBSERVE_LABEL}
						</Label>
						<p className="text-xs text-stone-500 dark:text-stone-400">
							{m.COLLECTOR_POLICY_NETOBSERVE_HINT}
						</p>
					</div>
					<Switch
						checked={policy.netObserve}
						onCheckedChange={(checked) => update({ netObserve: checked })}
					/>
				</div>

				{policy.netObserve && (
					<div className="ml-6 flex items-start justify-between gap-4 rounded-lg border border-stone-200 p-4 dark:border-stone-700">
						<div className="space-y-0.5">
							<Label>{m.COLLECTOR_POLICY_FINGERPRINT_LABEL}</Label>
							<p className="text-xs text-stone-500 dark:text-stone-400">
								{m.COLLECTOR_POLICY_FINGERPRINT_HINT}
							</p>
						</div>
						<Switch
							checked={policy.fingerprintKeys}
							onCheckedChange={(checked) => update({ fingerprintKeys: checked })}
						/>
					</div>
				)}

				{/* SHIELD: AI software inventory. */}
				<div className="flex items-start justify-between gap-4 rounded-lg border border-stone-200 p-4 dark:border-stone-700">
					<div className="space-y-0.5">
						<Label htmlFor="collector-policy-ai-software" className="flex items-center gap-2">
							<Boxes className="size-3.5" />
							{m.COLLECTOR_POLICY_AI_SOFTWARE_LABEL}
						</Label>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.COLLECTOR_POLICY_AI_SOFTWARE_HINT}</p>
					</div>
					<Switch
						id="collector-policy-ai-software"
						checked={policy.aiSoftware}
						disabled={isSaving}
						onCheckedChange={(checked) => update({ aiSoftware: checked })}
					/>
				</div>

				<div className="flex items-start justify-between gap-4 rounded-lg border border-stone-200 p-4 dark:border-stone-700">
					<div className="space-y-0.5">
						<Label>{m.COLLECTOR_POLICY_CONTENT_CAPTURE_LABEL}</Label>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.COLLECTOR_POLICY_CONTENT_CAPTURE_HINT}</p>
						{/* SHIELD: data retention decides what content is sent and kept. */}
						<p className="text-xs text-stone-500 dark:text-stone-400">
							{m.DATA_RETENTION_COLLECTION_NOTE}{" "}
							<Link href="/settings/data-retention" className="text-sky-700 underline dark:text-sky-400">
								{m.DATA_RETENTION_NAV}
							</Link>
						</p>
					</div>
					<div className="flex shrink-0 gap-1">
						{(
							[
								{ value: "minimal", label: m.COLLECTOR_POLICY_CONTENT_CAPTURE_MINIMAL },
								{ value: "metadata_only", label: m.COLLECTOR_POLICY_CONTENT_CAPTURE_METADATA },
								{ value: "full", label: m.COLLECTOR_POLICY_CONTENT_CAPTURE_FULL },
							] as { value: ContentCapture; label: string }[]
						).map((option) => (
							<button
								key={option.value}
								type="button"
								aria-pressed={policy.contentCapture === option.value}
								onClick={() => update({ contentCapture: option.value })}
								className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition ${
									policy.contentCapture === option.value
										? "border-stone-900 bg-stone-100 text-stone-900 dark:border-stone-100 dark:bg-stone-800 dark:text-stone-100"
										: "border-stone-200 text-stone-500 hover:bg-stone-50 dark:border-stone-700 dark:text-stone-400 dark:hover:bg-stone-800"
								}`}
							>
								{option.label}
							</button>
						))}
					</div>
				</div>

				<p className="text-xs text-stone-500 dark:text-stone-400">{m.COLLECTOR_POLICY_NARROWING_NOTE}</p>

				<div className="flex justify-end">
					<Button size="sm" onClick={handleSave} disabled={isSaving}>
						{isSaving && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
						{m.COLLECTOR_POLICY_SAVE}
					</Button>
				</div>
			</CardContent>
		</Card>
	);
}
