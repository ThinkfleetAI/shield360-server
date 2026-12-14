"use client";

// SHIELD: MCP server catalog and discovery — on Agent access → Tools & data.
// The MCP servers the collector found configured in AI clients on the
// organisation's computers, marked managed when a registered service covers
// them, and well-known MCP servers to add. Either opens the "Add a service"
// form filled in; nothing is registered until the administrator saves it.

import { useCallback, useEffect, useState } from "react";
import { BookOpen, ExternalLink, Laptop, Plus, Radar } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import type { ServicePrefill } from "./mcp-services-panel";

type CatalogServer = {
	id: string;
	name: string;
	slug: string;
	description: string;
	url: string;
	transport: "streamable-http" | "sse";
	authHint: string;
	docsUrl: string;
};

type DiscoveredServer = {
	name: string;
	transport: string;
	target: string;
	remote: boolean;
	clients: string[];
	machines: number;
	people: number;
	lastSeen: string;
	managedBy: { id: string; name: string } | null;
	catalogId: string | null;
};

type Discovery = { catalog: CatalogServer[]; discovered: DiscoveredServer[]; discoveredError: boolean };

const TH = "px-2 py-1.5 text-left text-xs font-medium text-stone-500 dark:text-stone-400";
const TD = "px-2 py-1.5 text-xs text-stone-700 dark:text-stone-300";

const slugOf = (name: string) =>
	name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "_")
		.replace(/^_+|_+$/g, "")
		.replace(/^[^a-z]+/, "")
		.slice(0, 32);

export function prefillFromCatalog(entry: CatalogServer): ServicePrefill {
	return { name: entry.name, slug: entry.slug, url: entry.url, transport: entry.transport, description: entry.description };
}

export function prefillFromDiscovered(server: DiscoveredServer, catalog: CatalogServer[]): ServicePrefill {
	const entry = server.catalogId ? catalog.find((c) => c.id === server.catalogId) : undefined;
	if (entry) return prefillFromCatalog(entry);
	// The collector keeps only the host: the path is for the administrator to complete.
	return { name: server.name, slug: slugOf(server.name), url: `https://${server.target}/`, transport: server.transport === "sse" ? "sse" : "streamable-http", description: "" };
}

export default function McpDiscoveryPanel({ onAdd }: { onAdd: (prefill: ServicePrefill) => void }) {
	const m = getMessage();
	const discovery = useFetchWrapper<Discovery>();
	const [catalogOpen, setCatalogOpen] = useState(false);

	const load = useCallback(() => {
		discovery.fireRequest({ requestType: "GET", url: "/api/agent-access/mcp-catalog", responseDataKey: "data" });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	useEffect(() => load(), [load]);

	const data = discovery.data;
	const catalog = data?.catalog ?? [];
	const discovered = data?.discovered ?? [];
	const unmanaged = discovered.filter((d) => !d.managedBy).length;

	return (
		<Card>
			<CardContent className="flex flex-col gap-3 p-4">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex items-center gap-2">
						<Radar className="h-4 w-4 text-stone-500" />
						<span className="font-medium">{m.MCP_DISCOVERY_TITLE}</span>
						{discovered.length > 0 && <Badge variant="outline">{m.MCP_DISCOVERY_UNMANAGED_COUNT(unmanaged, discovered.length)}</Badge>}
					</div>
					<Button size="sm" variant="outline" className="h-8 gap-1" disabled={!catalog.length} onClick={() => setCatalogOpen(true)}>
						<BookOpen className="h-4 w-4" />
						{m.MCP_CATALOG_OPEN}
					</Button>
				</div>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.MCP_DISCOVERY_INTRO}</p>

				{discovery.isLoading && !data && <p className="text-xs text-stone-500">{m.LOADING}…</p>}
				{!!discovery.error && !discovery.isLoading && <p className="text-xs text-red-700 dark:text-red-300">{m.MCP_DISCOVERY_LOAD_FAILED}</p>}
				{data?.discoveredError && <p className="text-xs text-amber-700 dark:text-amber-300">{m.MCP_DISCOVERY_UNAVAILABLE}</p>}
				{data && !data.discoveredError && discovered.length === 0 && (
					<p className="rounded-md border border-dashed border-stone-300 p-3 text-xs text-stone-500 dark:border-stone-700">{m.MCP_DISCOVERY_EMPTY}</p>
				)}

				{discovered.length > 0 && (
					<div className="max-h-80 overflow-auto rounded-md border border-stone-200 dark:border-stone-800">
						<table className="w-full">
							<thead className="sticky top-0 bg-stone-50 dark:bg-stone-900">
								<tr>
									<th className={TH}>{m.MCP_DISCOVERY_COL_SERVER}</th>
									<th className={TH}>{m.MCP_DISCOVERY_COL_WHERE}</th>
									<th className={TH}>{m.MCP_DISCOVERY_COL_CLIENTS}</th>
									<th className={TH}>{m.MCP_DISCOVERY_COL_REACH}</th>
									<th className={TH}>{m.MCP_DISCOVERY_COL_STATUS}</th>
								</tr>
							</thead>
							<tbody>
								{discovered.map((d) => (
									<tr key={d.name} className="border-t border-stone-100 dark:border-stone-800">
										<td className={`${TD} font-mono`}>{d.name}</td>
										<td className={TD}>
											<span className="inline-flex items-center gap-1">
												{d.remote ? null : <Laptop className="h-3 w-3" />}
												<span className="font-mono">{d.target || "—"}</span>
												<span className="text-stone-400">({d.transport || "?"})</span>
											</span>
										</td>
										<td className={TD}>{d.clients.join(", ") || "—"}</td>
										<td className={TD}>{m.MCP_DISCOVERY_REACH(d.machines, d.people)}</td>
										<td className={TD}>
											{d.managedBy ? (
												<Badge variant="outline">{m.MCP_DISCOVERY_MANAGED_BY(d.managedBy.name)}</Badge>
											) : d.remote ? (
												<Button size="xs" variant="outline" className="h-6 gap-1" onClick={() => onAdd(prefillFromDiscovered(d, catalog))}>
													<Plus className="h-3 w-3" />
													{m.MCP_DISCOVERY_REGISTER}
												</Button>
											) : (
												<span className="text-stone-500" title={m.MCP_DISCOVERY_LOCAL_HINT}>
													{m.MCP_DISCOVERY_LOCAL}
												</span>
											)}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</CardContent>

			<Dialog open={catalogOpen} onOpenChange={setCatalogOpen}>
				<DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
					<DialogHeader>
						<DialogTitle>{m.MCP_CATALOG_TITLE}</DialogTitle>
						<DialogDescription>{m.MCP_CATALOG_HELP}</DialogDescription>
					</DialogHeader>
					<ul className="flex flex-col divide-y divide-stone-200 dark:divide-stone-800">
						{catalog.map((entry) => (
							<li key={entry.id} className="flex items-start justify-between gap-3 py-2">
								<div className="min-w-0">
									<p className="text-sm font-medium">{entry.name}</p>
									<p className="text-xs text-stone-500 dark:text-stone-400">{entry.description}</p>
									<p className="text-xs text-stone-500 dark:text-stone-400">{entry.authHint}</p>
									<p className="truncate font-mono text-[11px] text-stone-500" title={entry.url}>
										{entry.url}
									</p>
									<a href={entry.docsUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[11px] underline">
										{m.MCP_CATALOG_DOCS}
										<ExternalLink className="h-3 w-3" />
									</a>
								</div>
								<Button
									size="xs"
									variant="outline"
									className="h-7 shrink-0 gap-1"
									onClick={() => {
										setCatalogOpen(false);
										onAdd(prefillFromCatalog(entry));
									}}
								>
									<Plus className="h-3.5 w-3.5" />
									{m.MCP_CATALOG_ADD}
								</Button>
							</li>
						))}
					</ul>
				</DialogContent>
			</Dialog>
		</Card>
	);
}
