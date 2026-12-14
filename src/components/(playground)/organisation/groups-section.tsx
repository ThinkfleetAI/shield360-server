"use client";

// SHIELD: workspaces — Organization → Groups. People given workspaces
// together ("SOC team", "Finance team"). Someone in several groups reaches
// every workspace of each, added to what their role gives. People join by
// hand here, or through a SCIM group the identity provider pushes.

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Plus, Trash2, UsersRound } from "lucide-react";
import getMessage from "@/constants/messages";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { WORKSPACE_IDS, type WorkspaceId } from "@/lib/workspaces/catalog";
import type { AccessGroupView, AccessGroupsPage } from "@/lib/workspaces/groups";
import { getRequestHeaders } from "@/utils/api";

async function api<T>(url: string, init?: RequestInit): Promise<T> {
	const res = await fetch(url, { ...init, headers: getRequestHeaders({ "Content-Type": "application/json" }) });
	const body = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error((body as { err?: string }).err || getMessage().ACCESS_GROUP_FAILED);
	return (body as { data: T }).data;
}

const toggle = <T,>(set: Set<T>, value: T, on: boolean) => {
	const next = new Set(set);
	if (on) next.add(value);
	else next.delete(value);
	return next;
};

function GroupDialog({
	open,
	group,
	page,
	onClose,
	onSaved,
}: {
	open: boolean;
	group?: AccessGroupView;
	page: AccessGroupsPage;
	onClose: () => void;
	onSaved: () => void;
}) {
	const m = getMessage();
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const [workspaces, setWorkspaces] = useState<Set<WorkspaceId>>(new Set());
	const [members, setMembers] = useState<Set<string>>(new Set());
	const [directory, setDirectory] = useState<Set<string>>(new Set());
	const [filter, setFilter] = useState("");
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		if (!open) return;
		setName(group?.name || "");
		setDescription(group?.description || "");
		setWorkspaces(new Set(group?.workspaces || []));
		setMembers(new Set(group?.memberIds || []));
		setDirectory(new Set(group?.directoryGroups || []));
		setFilter("");
	}, [open, group]);

	const shown = useMemo(() => {
		const needle = filter.trim().toLowerCase();
		return page.members.filter((person) => !needle || `${person.name || ""} ${person.email || ""}`.toLowerCase().includes(needle));
	}, [page.members, filter]);

	// A linked SCIM group that no longer exists still shows, so it can be removed.
	const directoryNames = useMemo(() => Array.from(new Set([...page.directoryGroups, ...(group?.directoryGroups || [])])), [page.directoryGroups, group]);

	const save = async () => {
		setSaving(true);
		try {
			const body = JSON.stringify({
				name,
				description,
				workspaces: Array.from(workspaces),
				memberIds: Array.from(members),
				directoryGroups: Array.from(directory),
			});
			if (group) await api(`/api/organisation/groups/${encodeURIComponent(group.id)}`, { method: "PATCH", body });
			else await api("/api/organisation/groups", { method: "POST", body });
			toast.success(m.ACCESS_GROUP_SAVED(name.trim()));
			onSaved();
			onClose();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : m.ACCESS_GROUP_FAILED);
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={(next) => (next ? null : onClose())}>
			<DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{group ? m.ACCESS_GROUP_EDIT_TITLE : m.ACCESS_GROUP_NEW_TITLE}</DialogTitle>
					<DialogDescription>{m.ACCESS_GROUP_DIALOG_DESCRIPTION}</DialogDescription>
				</DialogHeader>

				<div className="space-y-5">
					<div className="grid gap-3 sm:grid-cols-2">
						<label className="space-y-1">
							<span className="text-xs font-medium text-stone-600 dark:text-stone-300">{m.ACCESS_GROUP_NAME}</span>
							<Input id="access-group-name" value={name} maxLength={80} placeholder={m.ACCESS_GROUP_NAME_PLACEHOLDER} onChange={(e) => setName(e.target.value)} />
						</label>
						<label className="space-y-1">
							<span className="text-xs font-medium text-stone-600 dark:text-stone-300">{m.ACCESS_GROUP_DESCRIPTION}</span>
							<Textarea id="access-group-description" value={description} maxLength={500} rows={1} onChange={(e) => setDescription(e.target.value)} />
						</label>
					</div>

					<fieldset className="space-y-2">
						<legend className="text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.ACCESS_GROUP_WORKSPACES}</legend>
						<div className="grid gap-2 sm:grid-cols-2">
							{WORKSPACE_IDS.map((id) => (
								<label key={id} className="flex cursor-pointer items-start gap-2 rounded-md border border-stone-200 p-2.5 dark:border-stone-800">
									<Checkbox id={`access-group-ws-${id}`} checked={workspaces.has(id)} onCheckedChange={(on) => setWorkspaces((set) => toggle(set, id, on === true))} className="mt-0.5" />
									<span className="min-w-0">
										<span className="block text-sm font-medium">{m.WORKSPACE_NAMES[id]}</span>
										<span className="block text-xs text-stone-500 dark:text-stone-400">{m.WORKSPACE_HINTS[id]}</span>
									</span>
								</label>
							))}
						</div>
					</fieldset>

					<fieldset className="space-y-2">
						<legend className="text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">
							{m.ACCESS_GROUP_MEMBERS} <span className="font-normal normal-case tracking-normal">({members.size})</span>
						</legend>
						<Input id="access-group-member-filter" value={filter} placeholder={m.ACCESS_GROUP_MEMBER_FILTER} onChange={(e) => setFilter(e.target.value)} className="h-8 text-xs" />
						<div className="max-h-56 overflow-y-auto rounded-md border border-stone-200 dark:border-stone-800">
							{shown.length ? (
								shown.map((person) => (
									<label key={person.id} className="flex cursor-pointer items-center gap-2 border-b border-stone-100 px-2.5 py-1.5 text-sm last:border-0 dark:border-stone-800/60">
										<Checkbox id={`access-group-member-${person.id}`} checked={members.has(person.id)} onCheckedChange={(on) => setMembers((set) => toggle(set, person.id, on === true))} />
										<span className="min-w-0 truncate">{person.name || person.email}</span>
										{person.name && person.email ? <span className="min-w-0 truncate text-xs text-stone-500">{person.email}</span> : null}
									</label>
								))
							) : (
								<p className="px-2.5 py-3 text-xs text-stone-500">{m.ACCESS_GROUP_NO_MEMBERS_MATCH}</p>
							)}
						</div>
					</fieldset>

					<fieldset className="space-y-2">
						<legend className="text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.ACCESS_GROUP_DIRECTORY}</legend>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.ACCESS_GROUP_DIRECTORY_HINT}</p>
						{directoryNames.length ? (
							<div className="flex flex-wrap gap-2">
								{directoryNames.map((groupName) => (
									<label key={groupName} className="flex cursor-pointer items-center gap-1.5 rounded-md border border-stone-200 px-2 py-1 text-xs dark:border-stone-800">
										<Checkbox id={`access-group-dir-${groupName}`} checked={directory.has(groupName)} onCheckedChange={(on) => setDirectory((set) => toggle(set, groupName, on === true))} />
										{groupName}
									</label>
								))}
							</div>
						) : (
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.ACCESS_GROUP_DIRECTORY_EMPTY}</p>
						)}
					</fieldset>
				</div>

				<DialogFooter>
					<Button variant="ghost" onClick={onClose} disabled={saving}>
						{m.ACCESS_GROUP_CANCEL}
					</Button>
					<Button onClick={save} disabled={saving || !name.trim() || !workspaces.size}>
						{saving ? m.ACCESS_GROUP_SAVING : m.ACCESS_GROUP_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export default function GroupsSection() {
	const m = getMessage();
	const [page, setPage] = useState<AccessGroupsPage | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [editing, setEditing] = useState<AccessGroupView | undefined>();
	const [open, setOpen] = useState(false);
	const [removing, setRemoving] = useState<string | null>(null);

	const load = useCallback(async () => {
		try {
			setPage(await api<AccessGroupsPage>("/api/organisation/groups"));
			setError(null);
		} catch (e) {
			setError(e instanceof Error ? e.message : m.ACCESS_GROUP_LOAD_FAILED);
		}
	}, [m]);

	useEffect(() => {
		load();
	}, [load]);

	const remove = async (group: AccessGroupView) => {
		setRemoving(null);
		try {
			await api(`/api/organisation/groups/${encodeURIComponent(group.id)}`, { method: "DELETE" });
			toast.success(m.ACCESS_GROUP_REMOVED(group.name));
			load();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : m.ACCESS_GROUP_FAILED);
		}
	};

	if (error) return <p className="text-sm text-red-600 dark:text-red-400">{error}</p>;
	if (!page) return <IntermediateState type="loading" />;

	return (
		<section className="space-y-3">
			<div className="flex items-center justify-between gap-2">
				<div>
					<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.ACCESS_GROUPS_TITLE}</h3>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.ACCESS_GROUPS_DESCRIPTION}</p>
				</div>
				<Button
					size="sm"
					onClick={() => {
						setEditing(undefined);
						setOpen(true);
					}}
				>
					<Plus className="mr-1.5 h-3.5 w-3.5" />
					{m.ACCESS_GROUP_NEW}
				</Button>
			</div>

			{page.groups.length ? (
				<div className="overflow-x-auto rounded-lg border border-stone-200 dark:border-stone-800">
					<table className="w-full text-left text-sm">
						<thead className="text-xs text-stone-500 dark:text-stone-400">
							<tr className="border-b border-stone-200 dark:border-stone-800">
								<th className="px-3 py-2 font-medium">{m.ACCESS_GROUP_COLUMN_GROUP}</th>
								<th className="px-3 py-2 font-medium">{m.ACCESS_GROUP_COLUMN_WORKSPACES}</th>
								<th className="px-3 py-2 font-medium">{m.ACCESS_GROUP_COLUMN_PEOPLE}</th>
								<th className="px-3 py-2" />
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{page.groups.map((group) => (
								<tr key={group.id} className="border-b border-stone-100 align-top last:border-0 dark:border-stone-800/60">
									<td className="px-3 py-2">
										<div className="font-medium">{group.name}</div>
										{group.description ? <div className="text-xs text-stone-500 dark:text-stone-400">{group.description}</div> : null}
										{group.directoryGroups.length ? (
											<div className="mt-0.5 text-xs text-stone-500 dark:text-stone-400">{m.ACCESS_GROUP_LINKED(group.directoryGroups.join(", "))}</div>
										) : null}
									</td>
									<td className="px-3 py-2">
										<div className="flex flex-wrap gap-1">
											{group.workspaces.map((id) => (
												<Badge key={id} variant="secondary" className="text-xs font-normal">
													{m.WORKSPACE_NAMES[id]}
												</Badge>
											))}
										</div>
									</td>
									<td className="px-3 py-2 tabular-nums">{group.memberIds.length || "—"}</td>
									<td className="px-3 py-2 text-right">
										{removing === group.id ? (
											<div className="flex items-center justify-end gap-1">
												<span className="text-xs text-stone-500">{m.ACCESS_GROUP_REMOVE_CONFIRM}</span>
												<Button size="sm" variant="destructive" className="h-7 text-xs" onClick={() => remove(group)}>
													{m.ACCESS_GROUP_REMOVE}
												</Button>
												<Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setRemoving(null)}>
													{m.ACCESS_GROUP_CANCEL}
												</Button>
											</div>
										) : (
											<div className="flex justify-end gap-1">
												<Button
													size="sm"
													variant="ghost"
													className="h-7 text-xs"
													onClick={() => {
														setEditing(group);
														setOpen(true);
													}}
												>
													{m.ACCESS_GROUP_EDIT}
												</Button>
												<Button size="sm" variant="ghost" className="h-7 w-7 p-0 text-destructive" aria-label={m.ACCESS_GROUP_REMOVE} onClick={() => setRemoving(group.id)}>
													<Trash2 className="h-3.5 w-3.5" />
												</Button>
											</div>
										)}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : (
				<div className="flex items-start gap-3 rounded-lg border border-dashed border-stone-300 p-4 dark:border-stone-700">
					<UsersRound className="mt-0.5 h-4 w-4 shrink-0 text-stone-400" />
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.ACCESS_GROUPS_EMPTY}</p>
				</div>
			)}

			<GroupDialog open={open} group={editing} page={page} onClose={() => setOpen(false)} onSaved={load} />
		</section>
	);
}
