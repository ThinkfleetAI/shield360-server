"use client";

/**
 * Compliance → eDiscovery.
 *
 * Cases built on legal holds: search what the holds preserve, put hits in
 * review sets, tag them and export them with a chain of custody. Every
 * search, view, tag and export is recorded by the server.
 */

import { useCallback, useEffect, useState } from "react";
import { FolderSearch, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { formatDateTime } from "@/utils/date";
import getMessage from "@/constants/messages";
import { api, BASE, errorText, type FreeHold, type Overview } from "@/components/(playground)/compliance/ediscovery/api";
import CaseView from "@/components/(playground)/compliance/ediscovery/case-view";
import { Field, StatusBadge } from "@/components/(playground)/compliance/ediscovery/parts";

function NewCaseDialog({ open, freeHolds, onClose, onCreated }: { open: boolean; freeHolds: FreeHold[]; onClose: () => void; onCreated: (id: string) => void }) {
	const m = getMessage();
	const [name, setName] = useState("");
	const [matter, setMatter] = useState("");
	const [description, setDescription] = useState("");
	const [tags, setTags] = useState("");
	const [holdIds, setHoldIds] = useState<string[]>([]);
	const [saving, setSaving] = useState(false);

	const submit = async () => {
		setSaving(true);
		try {
			const created = await api<{ id: string }>(BASE, {
				method: "POST",
				body: JSON.stringify({
					name,
					matter,
					description,
					holdIds,
					customTags: tags
						.split(",")
						.map((t) => t.trim().toLowerCase())
						.filter(Boolean),
				}),
			});
			toast.success(m.EDISCOVERY_CREATED);
			setName("");
			setMatter("");
			setDescription("");
			setTags("");
			setHoldIds([]);
			onCreated(created.id);
		} catch (e) {
			toast.error(errorText(e, m.OPERATION_FAILED));
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="grid-cols-[minmax(0,1fr)] overflow-x-hidden sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{m.EDISCOVERY_NEW_CASE}</DialogTitle>
					<DialogDescription>{m.EDISCOVERY_NO_CASES_BODY}</DialogDescription>
				</DialogHeader>
				<div className="space-y-3">
					<Field label={m.EDISCOVERY_FIELD_NAME}>
						<Input value={name} onChange={(e) => setName(e.target.value)} />
					</Field>
					<Field label={m.EDISCOVERY_FIELD_MATTER} optional>
						<Input value={matter} onChange={(e) => setMatter(e.target.value)} />
					</Field>
					<div className="space-y-1 text-sm">
						<span className="font-medium text-stone-800 dark:text-stone-200">{m.EDISCOVERY_FIELD_HOLDS}</span>
						{freeHolds.length ? (
							<ul className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-stone-200 p-2 dark:border-stone-800">
								{freeHolds.map((h) => (
									<li key={h.id}>
										<label className="flex items-center gap-2 text-stone-800 dark:text-stone-200">
											<input
												type="checkbox"
												checked={holdIds.includes(h.id)}
												onChange={(e) => setHoldIds((l) => (e.target.checked ? [...l, h.id] : l.filter((x) => x !== h.id)))}
											/>
											{h.name}
											{h.reference ? <span className="text-xs text-stone-500 dark:text-stone-400">{h.reference}</span> : null}
										</label>
									</li>
								))}
							</ul>
						) : (
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.EDISCOVERY_NO_FREE_HOLDS}</p>
						)}
					</div>
					<Field label={m.EDISCOVERY_FIELD_CUSTOM_TAGS} optional>
						<Input value={tags} onChange={(e) => setTags(e.target.value)} />
					</Field>
					<Field label={m.EDISCOVERY_FIELD_DESCRIPTION} optional>
						<Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} />
					</Field>
				</div>
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>
						{m.EDISCOVERY_CANCEL}
					</Button>
					<Button onClick={submit} disabled={saving || !name.trim()}>
						{saving ? m.EDISCOVERY_CREATING : m.EDISCOVERY_CREATE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export default function Ediscovery() {
	const m = getMessage();
	const [overview, setOverview] = useState<Overview | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [creating, setCreating] = useState(false);
	const [opened, setOpened] = useState<string | null>(null);

	const load = useCallback(async () => {
		try {
			setOverview(await api<Overview>(BASE));
			setError(null);
		} catch (e) {
			setError(errorText(e, m.EDISCOVERY_LOAD_FAILED));
		}
	}, [m.EDISCOVERY_LOAD_FAILED]);

	useEffect(() => {
		load();
	}, [load]);

	if (error) return <p className="text-sm text-red-600 dark:text-red-400">{error}</p>;
	if (!overview) return <IntermediateState type="loading" />;

	if (opened) {
		return (
			<CaseView
				id={opened}
				overview={overview}
				onBack={() => {
					setOpened(null);
					load();
				}}
				onChanged={load}
			/>
		);
	}

	return (
		<div className="flex flex-col gap-4">
			<div className="flex items-center justify-end gap-2">
				{overview.canManage ? (
					<Button size="sm" onClick={() => setCreating(true)}>
						<Plus className="mr-1.5 h-3.5 w-3.5" />
						{m.EDISCOVERY_NEW_CASE}
					</Button>
				) : null}
			</div>

			{overview.cases.length ? (
				<div className="overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
					<table className="w-full text-left text-sm">
						<thead className="text-xs text-stone-500 dark:text-stone-400">
							<tr className="border-b border-stone-200 dark:border-stone-800">
								<th className="px-4 py-2 font-medium">{m.EDISCOVERY_COL_CASE}</th>
								<th className="px-4 py-2 font-medium">{m.EDISCOVERY_COL_STATUS}</th>
								<th className="px-4 py-2 font-medium">{m.EDISCOVERY_COL_HOLDS}</th>
								<th className="px-4 py-2 font-medium">{m.EDISCOVERY_COL_REVIEW_SETS}</th>
								<th className="px-4 py-2 font-medium">{m.EDISCOVERY_COL_MEMBERS}</th>
								<th className="px-4 py-2 font-medium">{m.EDISCOVERY_COL_OPENED}</th>
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{overview.cases.map((c) => (
								<tr
									key={c.id}
									onClick={() => setOpened(c.id)}
									className="cursor-pointer border-b border-stone-100 align-top last:border-0 hover:bg-stone-50 dark:border-stone-800/60 dark:hover:bg-stone-800/40"
								>
									<td className="px-4 py-2">
										<div className="font-medium">{c.name}</div>
										{c.matter ? <div className="text-xs text-stone-500 dark:text-stone-400">{c.matter}</div> : null}
									</td>
									<td className="px-4 py-2">
										<StatusBadge status={c.status} />
									</td>
									<td className="px-4 py-2 tabular-nums">{c.holdCount}</td>
									<td className="px-4 py-2 tabular-nums">{c.reviewSetCount}</td>
									<td className="px-4 py-2 tabular-nums">{c.memberCount}</td>
									<td className="px-4 py-2 text-xs text-stone-500 dark:text-stone-400">{formatDateTime(c.createdAt)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : (
				<div className="rounded-lg border border-dashed border-stone-300 p-8 text-center dark:border-stone-700">
					<FolderSearch className="mx-auto h-8 w-8 text-stone-400" />
					<p className="mt-2 text-sm font-medium text-stone-900 dark:text-stone-100">{m.EDISCOVERY_NO_CASES_TITLE}</p>
					<p className="mx-auto mt-1 max-w-lg text-sm text-stone-500 dark:text-stone-400">
						{overview.canManage ? m.EDISCOVERY_NO_CASES_BODY : m.EDISCOVERY_NO_CASES_MEMBER}
					</p>
				</div>
			)}

			<p className="text-xs text-stone-500 dark:text-stone-400">{m.EDISCOVERY_FOOTNOTE}</p>

			<NewCaseDialog
				open={creating}
				freeHolds={overview.freeHolds}
				onClose={() => setCreating(false)}
				onCreated={(id) => {
					setCreating(false);
					load();
					setOpened(id);
				}}
			/>
		</div>
	);
}
