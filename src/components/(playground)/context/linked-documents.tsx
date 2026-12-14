"use client";

// Documents linked to a context, from a document connector (SharePoint,
// OneDrive, Google Drive). An agent granted this context can read them, fetched live
// through the gateway with sensitive values redacted. Linking a file is the
// decision to share it with whoever may read the context.

import { useEffect, useMemo, useState } from "react";
import { FileText, Link2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import DocBrowser from "@/components/(playground)/documents/doc-browser";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { CrossModulePanel } from "@/components/module-teaser";

export type LinkedDocument = { resourceId: string; fileId: string; name: string };

type Source = { id: string; name: string; typeLabel: string };

/** The reserved meta-properties key the links live under. */
export const LINKED_DOCUMENTS_KEY = "documents";

export function readLinkedDocuments(meta: Record<string, unknown>): LinkedDocument[] {
	const raw = meta[LINKED_DOCUMENTS_KEY];
	const list = typeof raw === "string" ? (() => { try { return JSON.parse(raw); } catch { return []; } })() : raw;
	return Array.isArray(list)
		? list
				.filter((d) => d && typeof d === "object")
				.map((d) => ({ resourceId: String(d.resourceId || ""), fileId: String(d.fileId || ""), name: String(d.name || "") }))
				.filter((d) => d.resourceId && d.fileId)
		: [];
}

type LinkedDocumentsProps = {
	value: LinkedDocument[];
	onChange?: (next: LinkedDocument[]) => void;
	editable: boolean;
};

/**
 * SHIELD: product modules — document connectors are Security's (the agent
 * data gateway); on a Developer context page without it this is a teaser.
 */
export default function LinkedDocumentsCard(props: LinkedDocumentsProps) {
	return (
		<CrossModulePanel api="/api/documents" method="GET" what="documents">
			<LinkedDocumentsList {...props} />
		</CrossModulePanel>
	);
}

function LinkedDocumentsList({ value, onChange, editable }: LinkedDocumentsProps) {
	const m = getMessage();
	const sources = useFetchWrapper<{ sources: Source[] }>();
	const [sourceId, setSourceId] = useState("");

	useEffect(() => {
		sources.fireRequest({ requestType: "GET", url: "/api/documents", responseDataKey: "data" });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	const docSources = useMemo(() => sources.data?.sources || [], [sources.data]);
	const nameOf = (id: string) => docSources.find((s) => s.id === id)?.name || id;

	return (
		<Card className="shrink-0 border border-stone-200 dark:border-stone-800">
			<CardHeader className="p-4 pb-2">
				<CardTitle className="flex items-center gap-2 text-sm font-medium text-stone-700 dark:text-stone-300">
					<Link2 className="h-4 w-4" />
					{m.CONTEXT_LINKED_DOCUMENTS}
				</CardTitle>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.CONTEXT_LINKED_DOCUMENTS_HELP}</p>
			</CardHeader>
			<CardContent className="flex flex-col gap-2 p-4 pt-0">
				{value.length === 0 && <p className="text-xs text-stone-500">{m.CONTEXT_LINKED_DOCUMENTS_NONE}</p>}
				<ul className="flex flex-col gap-1">
					{value.map((doc) => (
						<li key={`${doc.resourceId}:${doc.fileId}`} className="flex items-center justify-between gap-2 rounded-md border border-stone-200 px-2 py-1 text-xs dark:border-stone-800">
							<span className="flex min-w-0 items-center gap-1.5">
								<FileText className="h-3.5 w-3.5 shrink-0 text-stone-500" />
								<span className="truncate">{doc.name}</span>
								<span className="shrink-0 text-stone-400">· {nameOf(doc.resourceId)}</span>
							</span>
							{editable && (
								<Button
									size="xs"
									variant="ghost"
									className="h-6"
									aria-label={m.DELETE}
									onClick={() => onChange?.(value.filter((d) => !(d.resourceId === doc.resourceId && d.fileId === doc.fileId)))}
								>
									<Trash2 className="h-3.5 w-3.5" />
								</Button>
							)}
						</li>
					))}
				</ul>
				{editable && (
					docSources.length === 0 ? (
						<p className="text-xs text-stone-500">
							{/* SHIELD: workspace isolation — Documents is Security's page. */}
							{m.CONTEXT_LINKED_DOCUMENTS_NO_SOURCES}
						</p>
					) : (
						<div className="flex flex-col gap-2">
							<Select value={sourceId} onValueChange={setSourceId}>
								<SelectTrigger className="h-8 text-xs"><SelectValue placeholder={m.CONTEXT_LINKED_DOCUMENTS_SOURCE} /></SelectTrigger>
								<SelectContent>
									{docSources.map((s) => (
										<SelectItem key={s.id} value={s.id}>{s.typeLabel}: {s.name}</SelectItem>
									))}
								</SelectContent>
							</Select>
							{sourceId && (
								<DocBrowser
									sourceId={sourceId}
									pick="files"
									onPick={(file) => {
										if (value.some((d) => d.resourceId === sourceId && d.fileId === file.id)) return;
										onChange?.([...value, { resourceId: sourceId, fileId: file.id, name: file.name }]);
									}}
								/>
							)}
						</div>
					)
				)}
			</CardContent>
		</Card>
	);
}
