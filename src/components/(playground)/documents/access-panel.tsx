"use client";

// Which agents may read which folders of which source. Deny by default: an
// agent reads nothing from a source until it is granted here (or on its own
// page in Agent Access). Folders are picked by browsing the source.

import { useState } from "react";
import Link from "next/link";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import getMessage from "@/constants/messages";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import DocBrowser, { type DocItem } from "./doc-browser";
import type { DocumentGrantRow, DocumentsOverview } from "./types";

type Draft = { agentId: string; sourceId: string; folders: DocItem[]; expiresAt: string };
const BLANK: Draft = { agentId: "", sourceId: "", folders: [], expiresAt: "" };

export default function DocumentsAccessPanel({ data, reload }: { data: DocumentsOverview; reload: () => void }) {
	const m = getMessage();
	const mutate = useFetchWrapper();
	const [dialogOpen, setDialogOpen] = useState(false);
	const [editing, setEditing] = useState<DocumentGrantRow | null>(null);
	const [draft, setDraft] = useState<Draft>(BLANK);
	const activeAgents = data.agents.filter((a) => !a.revoked);
	const sourceName = (id: string) => data.sources.find((s) => s.id === id)?.name || id;
	const sourceLabel = (id: string) => data.sources.find((s) => s.id === id)?.typeLabel || "";

	const openDialog = (grant: DocumentGrantRow | null) => {
		setEditing(grant);
		setDraft(
			grant
				? {
						agentId: grant.agentId,
						sourceId: grant.resourceId,
						folders: grant.scopes.map((id) => ({ id, name: grant.scopeLabels[id] || id, isFolder: true })),
						expiresAt: grant.expiresAt ? grant.expiresAt.slice(0, 10) : "",
					}
				: { ...BLANK, sourceId: data.sources.length === 1 ? data.sources[0].id : "" }
		);
		setDialogOpen(true);
	};

	const save = () =>
		mutate.fireRequest({
			requestType: "POST",
			url: "/api/documents/grants",
			body: JSON.stringify({
				agentId: draft.agentId,
				sourceId: draft.sourceId,
				scopes: draft.folders.map((f) => f.id),
				scopeLabels: Object.fromEntries(draft.folders.map((f) => [f.id, f.name])),
				expiresAt: draft.expiresAt ? new Date(`${draft.expiresAt}T23:59:59`).toISOString() : null,
			}),
			successCb: () => {
				toast.success(m.DOCUMENTS_SAVED, { id: "documents" });
				setDialogOpen(false);
				reload();
			},
			failureCb: (err?: string) => toast.error(err || m.AGENT_ACCESS_SAVE_FAILED, { id: "documents" }),
		});

	const revoke = (grant: DocumentGrantRow) =>
		mutate.fireRequest({
			requestType: "DELETE",
			url: `/api/documents/grants/${grant.id}`,
			successCb: () => {
				toast.success(m.DOCUMENTS_REVOKED, { id: "documents" });
				reload();
			},
			failureCb: (err?: string) => toast.error(err || m.AGENT_ACCESS_SAVE_FAILED, { id: "documents" }),
		});

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center justify-between gap-2">
				<p className="max-w-3xl text-sm text-stone-600 dark:text-stone-300">{m.DOCUMENTS_GRANT_HELP}</p>
				<Button size="sm" className="h-8 gap-1" disabled={!data.sources.length || !activeAgents.length} onClick={() => openDialog(null)}>
					<Plus className="h-4 w-4" />
					{m.DOCUMENTS_GRANT}
				</Button>
			</div>
			{!activeAgents.length && (
				<p className="text-xs text-stone-500">
					{m.DOCUMENTS_NO_AGENTS}{" "}
					<Link href="/agent-access" className="underline underline-offset-2">{m.FEATURE_AGENT_ACCESS}</Link>
				</p>
			)}
			{!data.sources.length && (
				<p className="text-xs text-stone-500">
					{m.DOCUMENTS_NO_SOURCES}{" "}
					<Link href="/connectors" className="underline underline-offset-2">{m.DOCUMENTS_ADD_SOURCE}</Link>
				</p>
			)}

			{data.grants.length === 0 ? (
				<p className="rounded-md border border-dashed border-stone-300 p-4 text-sm text-stone-500 dark:border-stone-700">{m.DOCUMENTS_NO_GRANTS}</p>
			) : (
				<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
					<table className="w-full text-xs">
						<thead>
							<tr className="border-b border-stone-200 text-left text-stone-500 dark:border-stone-800">
								<th className="px-3 py-2 font-medium">{m.DOCUMENTS_AGENT}</th>
								<th className="px-3 py-2 font-medium">{m.DOCUMENTS_SOURCE}</th>
								<th className="px-3 py-2 font-medium">{m.DOCUMENTS_FOLDERS}</th>
								<th className="px-3 py-2 font-medium">{m.DOCUMENTS_EXPIRES}</th>
								<th className="px-3 py-2" />
							</tr>
						</thead>
						<tbody>
							{data.grants.map((g) => (
								<tr key={g.id} className="border-b border-stone-100 last:border-0 dark:border-stone-900">
									<td className="px-3 py-2">
										{g.agentName}
										{g.agentRevoked && <Badge variant="outline" className="ml-2 border-red-300 text-red-600">{m.AGENT_ACCESS_REVOKED}</Badge>}
									</td>
									<td className="px-3 py-2">
										<span className="text-stone-500">{sourceLabel(g.resourceId)}:</span> {sourceName(g.resourceId)}
									</td>
									<td className="px-3 py-2">
										{g.scopes.length === 0 ? (
											<span className="text-amber-600">{m.DOCUMENTS_EVERYTHING}</span>
										) : (
											<div className="flex flex-wrap gap-1">
												{g.scopes.map((id) => (
													<Badge key={id} variant="outline" className="font-normal" title={id}>
														{g.scopeLabels[id] || id}
													</Badge>
												))}
											</div>
										)}
									</td>
									<td className="whitespace-nowrap px-3 py-2 text-stone-500">{g.expiresAt ? formatDateTime(g.expiresAt) : m.DOCUMENTS_NEVER}</td>
									<td className="whitespace-nowrap px-3 py-2 text-right">
										<Button size="xs" variant="ghost" className="h-7" aria-label={m.DOCUMENTS_EDIT} title={m.DOCUMENTS_EDIT} onClick={() => openDialog(g)}>
											<Pencil className="h-3.5 w-3.5" />
										</Button>
										<Button size="xs" variant="ghost" className="h-7 text-red-600" aria-label={m.DOCUMENTS_REVOKE} title={m.DOCUMENTS_REVOKE} onClick={() => revoke(g)}>
											<Trash2 className="h-3.5 w-3.5" />
										</Button>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}

			<Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
				<DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
					<DialogHeader>
						<DialogTitle>{m.DOCUMENTS_GRANT_TITLE}</DialogTitle>
						<DialogDescription>{m.DOCUMENTS_GRANT_HELP}</DialogDescription>
					</DialogHeader>
					<div className="flex flex-col gap-3">
						<div className="flex flex-col gap-1">
							<Label className="text-xs">{m.DOCUMENTS_AGENT}</Label>
							<Select value={draft.agentId} onValueChange={(v) => setDraft((d) => ({ ...d, agentId: v }))} disabled={!!editing}>
								<SelectTrigger className="h-8 text-xs"><SelectValue placeholder={m.AGENT_ACCESS_CHOOSE} /></SelectTrigger>
								<SelectContent>
									{activeAgents.map((a) => (
										<SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
						<div className="flex flex-col gap-1">
							<Label className="text-xs">{m.DOCUMENTS_SOURCE}</Label>
							<Select value={draft.sourceId} onValueChange={(v) => setDraft((d) => ({ ...d, sourceId: v, folders: [] }))} disabled={!!editing}>
								<SelectTrigger className="h-8 text-xs"><SelectValue placeholder={m.AGENT_ACCESS_CHOOSE} /></SelectTrigger>
								<SelectContent>
									{data.sources.map((s) => (
										<SelectItem key={s.id} value={s.id}>{s.typeLabel}: {s.name}</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
						{draft.sourceId && (
							<div className="flex flex-col gap-2">
								<Label className="text-xs">{m.DOCUMENTS_FOLDERS}</Label>
								{draft.folders.length === 0 ? (
									<p className="text-xs text-amber-600">{m.DOCUMENTS_EVERYTHING}</p>
								) : (
									<div className="flex flex-wrap gap-1">
										{draft.folders.map((f) => (
											<Badge key={f.id} variant="outline" className="gap-1 font-normal">
												{f.name}
												<button
													type="button"
													aria-label={m.DELETE}
													onClick={() => setDraft((d) => ({ ...d, folders: d.folders.filter((x) => x.id !== f.id) }))}
												>
													×
												</button>
											</Badge>
										))}
									</div>
								)}
								<DocBrowser
									sourceId={draft.sourceId}
									pick="folders"
									onPick={(folder) =>
										setDraft((d) => (d.folders.some((x) => x.id === folder.id) ? d : { ...d, folders: [...d.folders, folder] }))
									}
								/>
							</div>
						)}
						<div className="flex flex-col gap-1">
							<Label className="text-xs">{m.DOCUMENTS_EXPIRES}</Label>
							<Input
								type="date"
								className="h-8 w-44 text-xs"
								value={draft.expiresAt}
								onChange={(e) => setDraft((d) => ({ ...d, expiresAt: e.target.value }))}
							/>
						</div>
						<Button size="sm" className="w-fit" disabled={!draft.agentId || !draft.sourceId || mutate.isLoading} onClick={save}>
							{m.DOCUMENTS_GRANT}
						</Button>
					</div>
				</DialogContent>
			</Dialog>
		</div>
	);
}
