"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import getMessage from "@/constants/messages";
import AccessLog from "./access-log";
import Authorizations from "./authorizations";
import Dictionary from "./dictionary";
import { MUTED, callGateway, type GatewayView } from "./shared";
import TryIt from "./try-it";

// SHIELD: agent data gateway — Govern → Data dictionary. The
// dictionary, the authorization objects, a governed test query and the access
// log for the current environment. Presentation only: every route checks the
// caller's permission and environment again.

export default function DataGateway() {
	const m = getMessage();
	const [view, setView] = useState<GatewayView | null>(null);
	const [failed, setFailed] = useState<string | null>(null);

	const load = useCallback(async () => {
		setFailed(null);
		try {
			setView(await callGateway<GatewayView>("/api/data-gateway"));
		} catch (e) {
			setFailed((e as Error).message || m.DATA_GATEWAY_LOAD_FAILED);
		}
	}, [m.DATA_GATEWAY_LOAD_FAILED]);

	useEffect(() => {
		load();
	}, [load]);

	if (failed) {
		return (
			<div className="flex items-center gap-3 rounded-md border border-red-200 p-4 text-sm text-red-700 dark:border-red-900 dark:text-red-300">
				{failed}
				<Button size="sm" variant="outline" onClick={load}>
					{m.DATA_GATEWAY_RETRY}
				</Button>
			</div>
		);
	}
	if (!view) return <p className={MUTED}>{m.DATA_GATEWAY_LOADING}</p>;

	return (
		<div className="flex flex-col gap-4">
			{!view.canManage && <p className="rounded-md border border-stone-200 bg-stone-50 p-3 text-xs text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300">{m.DATA_GATEWAY_READ_ONLY}</p>}
			<p className={MUTED}>{m.DATA_GATEWAY_MCP_HINT}</p>
			<Tabs defaultValue={view.dictionary.length && view.authorizations.length ? "try" : "dictionary"}>
				<TabsList>
					<TabsTrigger value="dictionary">{m.DATA_GATEWAY_TAB_DICTIONARY}</TabsTrigger>
					<TabsTrigger value="authorizations">{m.DATA_GATEWAY_TAB_AUTHORIZATIONS}</TabsTrigger>
					<TabsTrigger value="try">{m.DATA_GATEWAY_TAB_TRY}</TabsTrigger>
					<TabsTrigger value="access">{m.DATA_GATEWAY_TAB_ACCESS}</TabsTrigger>
				</TabsList>
				<TabsContent value="dictionary" className="pt-3">
					<Dictionary tables={view.dictionary} canManage={view.canManage} onChanged={load} />
				</TabsContent>
				<TabsContent value="authorizations" className="pt-3">
					<Authorizations authorizations={view.authorizations} agents={view.agents} dictionary={view.dictionary} canManage={view.canManage} onChanged={load} />
				</TabsContent>
				<TabsContent value="try" className="pt-3">
					<TryIt authorizations={view.authorizations} agents={view.agents} dictionary={view.dictionary} onRan={load} />
				</TabsContent>
				<TabsContent value="access" className="pt-3">
					<AccessLog />
				</TabsContent>
			</Tabs>
		</div>
	);
}
