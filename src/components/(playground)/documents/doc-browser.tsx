"use client";

// Browsing a document source through its admin connection: folders to grant,
// or files to link to a context. Names and ids only; no content is fetched.

import { useEffect, useState } from "react";
import { ChevronRight, FileText, Folder, Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

export type DocItem = { id: string; name: string; isFolder: boolean; mimeType?: string };

export default function DocBrowser({
	sourceId,
	pick,
	onPick,
}: {
	/** A documents connector id. */
	sourceId: string;
	/** What can be chosen: folders (to grant), files (to link), or nothing (just looking). */
	pick: "folders" | "files" | "none";
	onPick?: (item: DocItem) => void;
}) {
	const m = getMessage();
	const listing = useFetchWrapper<DocItem[]>();
	const [trail, setTrail] = useState<DocItem[]>([]);
	const [query, setQuery] = useState("");

	const load = (folder?: string, q?: string) => {
		const params = new URLSearchParams();
		if (folder) params.set("folder", folder);
		if (q) params.set("q", q);
		listing.fireRequest({
			requestType: "GET",
			url: `/api/documents/${encodeURIComponent(sourceId)}/browse?${params}`,
			responseDataKey: "data",
		});
	};

	useEffect(() => {
		setTrail([]);
		setQuery("");
		load();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [sourceId]);

	const items = Array.isArray(listing.data) ? listing.data : [];
	const failed = !listing.isLoading && listing.error ? String(listing.error) : "";
	const open = (folder: DocItem) => {
		setTrail((t) => [...t, folder]);
		load(folder.id);
	};
	const goTo = (index: number) => {
		const next = trail.slice(0, index + 1);
		setTrail(next);
		load(next[next.length - 1]?.id);
	};

	return (
		<div className="flex flex-col gap-2 rounded-md border border-stone-200 p-2 dark:border-stone-800">
			<div className="flex flex-wrap items-center gap-1 text-xs">
				<button type="button" className="hover:underline" onClick={() => { setTrail([]); load(); }}>
					{m.AGENT_ACCESS_DOCS_TOP}
				</button>
				{trail.map((folder, i) => (
					<span key={folder.id} className="inline-flex items-center gap-1">
						<ChevronRight className="h-3 w-3" />
						<button type="button" className="hover:underline" onClick={() => goTo(i)}>{folder.name}</button>
					</span>
				))}
			</div>
			{pick !== "folders" && (
				<form
					className="flex gap-1"
					onSubmit={(e) => {
						e.preventDefault();
						load(undefined, query.trim());
					}}
				>
					<Input className="h-7 text-xs" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={m.AGENT_ACCESS_DOCS_SEARCH} />
					<Button type="submit" size="xs" variant="outline" className="h-7"><Search className="h-3.5 w-3.5" /></Button>
				</form>
			)}
			{pick === "folders" && trail.length > 0 && (
				<Button size="xs" variant="outline" className="h-7 w-fit gap-1" onClick={() => onPick?.(trail[trail.length - 1])}>
					<Plus className="h-3.5 w-3.5" />
					{m.AGENT_ACCESS_DOCS_ALLOW_THIS(trail[trail.length - 1].name)}
				</Button>
			)}
			<ul className="flex max-h-56 flex-col overflow-y-auto text-xs">
				{listing.isLoading && <li className="px-1 py-1 text-stone-500">{m.AGENT_ACCESS_DOCS_LOADING}</li>}
				{failed && <li className="px-1 py-1 text-red-600">{failed}</li>}
				{!listing.isLoading && !failed && items.length === 0 && <li className="px-1 py-1 text-stone-500">{m.AGENT_ACCESS_DOCS_EMPTY}</li>}
				{items.map((item) => (
					<li key={item.id} className="flex items-center justify-between gap-2 rounded-sm px-1 py-1 hover:bg-stone-100 dark:hover:bg-stone-900">
						{item.isFolder ? (
							<button type="button" className="flex min-w-0 items-center gap-1.5 text-left" onClick={() => open(item)}>
								<Folder className="h-3.5 w-3.5 shrink-0 text-amber-600" />
								<span className="truncate">{item.name}</span>
							</button>
						) : (
							<span className="flex min-w-0 items-center gap-1.5">
								<FileText className="h-3.5 w-3.5 shrink-0 text-stone-500" />
								<span className="truncate">{item.name}</span>
							</span>
						)}
						{((pick === "folders" && item.isFolder) || (pick === "files" && !item.isFolder)) && (
							<Button size="xs" variant="ghost" className="h-6 gap-1" onClick={() => onPick?.(item)}>
								<Plus className="h-3 w-3" />
								{pick === "folders" ? m.AGENT_ACCESS_DOCS_ALLOW : m.AGENT_ACCESS_DOCS_LINK}
							</Button>
						)}
					</li>
				))}
			</ul>
		</div>
	);
}
