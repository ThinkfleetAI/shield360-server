"use client";

/**
 * SHIELD: the organisation's own cloud AI endpoints (Azure OpenAI, Bedrock,
 * regional Vertex, an internal gateway). Collectors receive them in the AI
 * catalog with their policy and recognise connections to them like model
 * APIs. The route validates and authorizes; this form only edits the list.
 */

import { useEffect, useState } from "react";
import { Cloud, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { COLLECTOR_POLICY_SAVED_EVENT } from "@/lib/platform/collector/proxy-setup";
import type { AiEndpoint } from "@/lib/platform/collector/ai-endpoints";

const URL_PATH = "/api/collector/ai-endpoints";
const TOAST_ID = "collector-ai-endpoints";

export default function AiEndpointsSettings() {
	const m = getMessage();
	const [text, setText] = useState("");
	const [saved, setSaved] = useState<AiEndpoint[]>([]);
	const [netObserve, setNetObserve] = useState<boolean | null>(null);

	const { data, error: loadError, fireRequest: load, isLoading } = useFetchWrapper<{ endpoints: AiEndpoint[] }>();
	const { fireRequest: loadPolicy } = useFetchWrapper<{ netObserve?: boolean }>();
	const { fireRequest: save, isLoading: isSaving } = useFetchWrapper<{ endpoints: AiEndpoint[] }>();

	const reload = () => load({ requestType: "GET", url: URL_PATH });

	useEffect(() => {
		load({ requestType: "GET", url: URL_PATH });
	}, [load]);

	// Whether machines look for these at all: Shadow-AI discovery is a
	// separate switch in the policy above.
	useEffect(() => {
		const read = () =>
			loadPolicy({
				requestType: "GET",
				url: "/api/collector/policy",
				successCb: (policy?: { netObserve?: boolean }) => setNetObserve(policy?.netObserve === true),
			});
		read();
		window.addEventListener(COLLECTOR_POLICY_SAVED_EVENT, read);
		return () => window.removeEventListener(COLLECTOR_POLICY_SAVED_EVENT, read);
	}, [loadPolicy]);

	useEffect(() => {
		if (data?.endpoints) {
			setSaved(data.endpoints);
			setText(data.endpoints.map((e) => e.host).join("\n"));
		}
	}, [data]);

	const handleSave = () => {
		toast.loading(m.SAVING, { id: TOAST_ID });
		save({
			requestType: "PUT",
			url: URL_PATH,
			body: JSON.stringify({ hosts: text.split(/[\n,]/).map((h) => h.trim()).filter(Boolean) }),
			successCb: (result?: { endpoints: AiEndpoint[] }) => {
				const endpoints = result?.endpoints || [];
				setSaved(endpoints);
				setText(endpoints.map((e) => e.host).join("\n"));
				toast.success(m.COLLECTOR_AI_ENDPOINTS_SAVED, { id: TOAST_ID });
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED, { id: TOAST_ID }),
		});
	};

	if (isLoading && !data) {
		return (
			<div className="w-full max-w-3xl animate-pulse">
				<div className="h-40 bg-stone-100 dark:bg-stone-900" />
			</div>
		);
	}

	// Saving without the stored list would replace it with an empty one.
	if (loadError && !data) {
		return (
			<Card className="w-full max-w-3xl">
				<CardContent className="flex items-center justify-between gap-4 py-4">
					<p className="text-sm text-red-600 dark:text-red-400">{m.COLLECTOR_AI_ENDPOINTS_LOAD_FAILED}</p>
					<Button size="sm" variant="outline" onClick={reload}>
						{m.COLLECTOR_AI_ENDPOINTS_RETRY}
					</Button>
				</CardContent>
			</Card>
		);
	}

	return (
		<Card className="w-full max-w-3xl">
			<CardHeader className="pb-4">
				<CardTitle className="flex items-center gap-2 text-base">
					<Cloud className="size-4" />
					{m.COLLECTOR_AI_ENDPOINTS_TITLE}
				</CardTitle>
				<p className="text-sm font-normal text-stone-500 dark:text-stone-400">{m.COLLECTOR_AI_ENDPOINTS_DESCRIPTION}</p>
			</CardHeader>
			<CardContent className="space-y-3">
				{netObserve === false && (
					<p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
						{m.COLLECTOR_AI_ENDPOINTS_NETOBSERVE_OFF}
					</p>
				)}
				<div className="space-y-1.5">
					<Label htmlFor="collector-ai-endpoints">{m.COLLECTOR_AI_ENDPOINTS_LABEL}</Label>
					<Textarea
						id="collector-ai-endpoints"
						value={text}
						onChange={(e) => setText(e.target.value)}
						placeholder={m.COLLECTOR_AI_ENDPOINTS_PLACEHOLDER}
						rows={5}
						spellCheck={false}
						className="font-mono text-xs"
						disabled={isSaving}
					/>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.COLLECTOR_AI_ENDPOINTS_HINT}</p>
				</div>
				{saved.length === 0 ? (
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.COLLECTOR_AI_ENDPOINTS_EMPTY}</p>
				) : (
					<ul className="flex flex-wrap gap-1.5">
						{saved.map((e) => (
							<li key={e.host}>
								<Badge variant="outline" className="gap-1 font-normal">
									<span className="font-mono">{e.host}</span>
									<span className="text-stone-500 dark:text-stone-400">· {m.COLLECTOR_AI_ENDPOINTS_PROVIDER[e.provider] || e.provider}</span>
								</Badge>
							</li>
						))}
					</ul>
				)}
				<div className="flex justify-end">
					<Button size="sm" onClick={handleSave} disabled={isSaving}>
						{isSaving && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
						{m.COLLECTOR_AI_ENDPOINTS_SAVE}
					</Button>
				</div>
			</CardContent>
		</Card>
	);
}
