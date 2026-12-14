"use client";

/**
 * Visibility → Setup: the AI providers and models the organisation approves.
 * Nothing is blocked; use outside the list is reported on the overview.
 */

import { useEffect, useRef, useState } from "react";
import { BadgeCheck, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import type { ApprovedModelsPolicy } from "@/lib/platform/governance/approved-models";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
// SHIELD: an AI analyst suggestion to approve or prune entries, filled in for review.
import { SuggestionBanner, useSuggestionPrefill } from "@/components/(playground)/analyst/suggestion-prefill";
import { scrollWithinPage } from "@/utils/scroll-within-page";

type Payload = { policy: ApprovedModelsPolicy };

const TOAST_ID = "approved-models";

const lines = (text: string) =>
	text
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);

export default function ApprovedModelsSettings() {
	const m = getMessage();
	const [enabled, setEnabled] = useState(false);
	const [providers, setProviders] = useState("");
	const [models, setModels] = useState("");

	const { data, error, fireRequest: load, isLoading } = useFetchWrapper<Payload>();
	const { fireRequest: save, isLoading: isSaving } = useFetchWrapper<Payload>();

	const apply = (policy?: ApprovedModelsPolicy) => {
		if (!policy) return;
		setEnabled(policy.enabled);
		setProviders(policy.providers.join("\n"));
		setModels(policy.models.join("\n"));
	};

	useEffect(() => {
		load({ requestType: "GET", url: "/api/governance/approved-models" });
	}, [load]);

	useEffect(() => {
		if (!data?.policy) return;
		setEnabled(data.policy.enabled);
		setProviders(data.policy.providers.join("\n"));
		setModels(data.policy.models.join("\n"));
	}, [data]);

	// SHIELD: once the saved list is in, a suggestion's list replaces the fields; nothing is saved until Save.
	const prefill = useSuggestionPrefill<{ policy?: ApprovedModelsPolicy }>();
	const filled = useRef(false);
	const cardRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (filled.current || prefill.state !== "ready" || !data?.policy || !prefill.proposed.policy) return;
		filled.current = true;
		const policy = prefill.proposed.policy;
		setEnabled(policy.enabled);
		setProviders(policy.providers.join("\n"));
		setModels(policy.models.join("\n"));
		scrollWithinPage(cardRef.current, { block: "start" });
	}, [prefill, data]);

	const handleSave = () => {
		toast.loading(m.SAVING, { id: TOAST_ID });
		save({
			requestType: "PUT",
			url: "/api/governance/approved-models",
			body: JSON.stringify({ enabled, providers: lines(providers), models: lines(models) }),
			successCb: (response?: Payload) => {
				apply(response?.policy);
				toast.success(m.APPROVED_MODELS_SAVED, { id: TOAST_ID });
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

	return (
		<Card ref={cardRef} className="w-full max-w-3xl">
			<CardHeader className="pb-4">
				<CardTitle className="flex items-center gap-2 text-base">
					<BadgeCheck className="h-4 w-4" />
					{m.APPROVED_MODELS_TITLE}
				</CardTitle>
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.APPROVED_MODELS_DESCRIPTION}</p>
			</CardHeader>
			<CardContent className="flex flex-col gap-6">
				<SuggestionBanner prefill={prefill} />
				{error ? <p className="text-sm text-red-600 dark:text-red-400">{m.OPERATION_FAILED}</p> : null}
				<div className="flex items-start justify-between gap-4">
					<div className="flex flex-col gap-1">
						<Label htmlFor="approved-models-enabled" className="text-sm font-medium">
							{m.APPROVED_MODELS_ENABLED_LABEL}
						</Label>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.APPROVED_MODELS_ENABLED_HELP}</p>
					</div>
					<Switch id="approved-models-enabled" checked={enabled} onCheckedChange={setEnabled} />
				</div>

				<div className="flex flex-col gap-2">
					<Label htmlFor="approved-models-providers" className="text-sm font-medium">
						{m.APPROVED_MODELS_PROVIDERS_LABEL}
					</Label>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.APPROVED_MODELS_PROVIDERS_HELP}</p>
					<Textarea
						id="approved-models-providers"
						value={providers}
						onChange={(e) => setProviders(e.target.value)}
						rows={4}
						spellCheck={false}
						className="font-mono text-xs"
					/>
				</div>

				<div className="flex flex-col gap-2">
					<Label htmlFor="approved-models-models" className="text-sm font-medium">
						{m.APPROVED_MODELS_MODELS_LABEL}
					</Label>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.APPROVED_MODELS_MODELS_HELP}</p>
					<Textarea
						id="approved-models-models"
						value={models}
						onChange={(e) => setModels(e.target.value)}
						rows={4}
						spellCheck={false}
						className="font-mono text-xs"
					/>
				</div>

				<div className="flex justify-end">
					<Button type="button" onClick={handleSave} disabled={isSaving}>
						{isSaving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
						{m.SAVE}
					</Button>
				</div>
			</CardContent>
		</Card>
	);
}
