"use client";

/**
 * Organisation → Roles.
 *
 * What each role allows, and who holds it. An administrator builds a role by
 * ticking the things it may do, in the words the catalog uses — no permission
 * strings, and nothing to tick that the application does not actually check.
 *
 * The roles Shield360 ships are shown but not editable: "Viewer" should mean
 * the same thing in every organisation. An organisation that wants something
 * different makes its own.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Lock, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import IntermediateState from "@/components/(playground)/intermediate-state";
import type { Permission } from "@/lib/rbac/catalog";
import type { MemberDefaults, RoleView } from "@/lib/rbac/roles";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getRequestHeaders } from "@/utils/api";

type Catalog = { roles: RoleView[]; catalog: Permission[]; defaults: MemberDefaults };

async function api<T>(url: string, init?: RequestInit): Promise<T> {
	const res = await fetch(url, { ...init, headers: getRequestHeaders({ "Content-Type": "application/json" }) });
	const body = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error((body as { err?: string }).err || "That could not be done.");
	return (body as { data: T }).data;
}

function RoleDialog({
	open,
	role,
	catalog,
	onClose,
	onSaved,
}: {
	open: boolean;
	/** The role being changed, or undefined when making a new one. */
	role?: RoleView;
	catalog: Permission[];
	onClose: () => void;
	onSaved: () => void;
}) {
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const [chosen, setChosen] = useState<Set<string>>(new Set());
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		setName(role?.name || "");
		setDescription(role?.description || "");
		setChosen(new Set(role?.permissions || []));
	}, [role, open]);

	const groups = useMemo(() => {
		const byGroup = new Map<string, Permission[]>();
		for (const p of catalog) byGroup.set(p.group, [...(byGroup.get(p.group) || []), p]);
		return Array.from(byGroup.entries());
	}, [catalog]);

	const toggle = (key: string) =>
		setChosen((current) => {
			const next = new Set(current);
			if (next.has(key)) next.delete(key);
			else next.add(key);
			return next;
		});

	const save = async () => {
		setSaving(true);
		try {
			const body = JSON.stringify({ name, description, permissions: Array.from(chosen) });
			if (role) await api(`/api/organisation/roles/${role.id}`, { method: "PATCH", body });
			else await api("/api/organisation/roles", { method: "POST", body });
			toast.success(role ? "Role updated." : "Role created.");
			onSaved();
			onClose();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : "That could not be saved.");
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="grid-cols-[minmax(0,1fr)] overflow-x-hidden sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>{role ? `Edit ${role.name}` : "New role"}</DialogTitle>
					<DialogDescription>Tick what this role may do. Anything left unticked is refused.</DialogDescription>
				</DialogHeader>
				<div className="space-y-3">
					<label className="block space-y-1 text-sm">
						<span className="font-medium text-stone-800 dark:text-stone-200">Name</span>
						<Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Security reviewer" />
					</label>
					<label className="block space-y-1 text-sm">
						<span className="font-medium text-stone-800 dark:text-stone-200">What it is for <span className="font-normal text-stone-500">(optional)</span></span>
						<Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
					</label>
					<div className="max-h-[40vh] space-y-4 overflow-y-auto pr-1">
						{groups.map(([group, permissions]) => (
							<section key={group}>
								<h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{group}</h4>
								<ul className="space-y-1">
									{permissions.map((p) => (
										<li key={p.key}>
											<label className="flex cursor-pointer items-start gap-2 rounded-sm px-1 py-1 hover:bg-stone-50 dark:hover:bg-stone-800/50">
												<input
													type="checkbox"
													className="mt-1"
													checked={chosen.has(p.key)}
													onChange={() => toggle(p.key)}
												/>
												<span className="text-sm">
													<span className="text-stone-900 dark:text-stone-100">{p.name}</span>
													{p.sensitive ? (
														<Badge variant="outline" className="ml-1.5 h-4 px-1 text-[10px] text-amber-700 dark:text-amber-400">
															sensitive
														</Badge>
													) : null}
													<span className="block text-xs text-stone-500 dark:text-stone-400">{p.description}</span>
												</span>
											</label>
										</li>
									))}
								</ul>
							</section>
						))}
					</div>
				</div>
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>Cancel</Button>
					<Button onClick={save} disabled={saving || !name.trim() || chosen.size === 0}>
						{saving ? "Saving…" : role ? "Save role" : "Create role"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export default function RolesSection() {
	const [data, setData] = useState<Catalog | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [editing, setEditing] = useState<RoleView | undefined>();
	const [open, setOpen] = useState(false);

	const load = useCallback(async () => {
		try {
			setData(await api<Catalog>("/api/organisation/roles"));
			setError(null);
		} catch (e) {
			setError(e instanceof Error ? e.message : "Roles could not be loaded.");
		}
	}, []);

	useEffect(() => {
		load();
	}, [load]);

	const saveDefaults = async (change: Partial<MemberDefaults> | { memberProvisioning: string }) => {
		try {
			await api<MemberDefaults>("/api/organisation/roles", { method: "PATCH", body: JSON.stringify(change) });
			toast.success("Saved.");
			load();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : "That could not be saved.");
		}
	};

	const remove = async (role: RoleView) => {
		try {
			await api(`/api/organisation/roles/${role.id}`, { method: "DELETE" });
			toast.success(`${role.name} removed.`);
			load();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : "That could not be removed.");
		}
	};

	if (error) return <p className="text-sm text-red-600 dark:text-red-400">{error}</p>;
	if (!data) return <IntermediateState type="loading" />;

	// A role that can manage the organisation is not offered as the default.
	const assignable = data.roles.filter(
		(role) => !role.permissions.includes("*") && !role.permissions.some((key) => key.startsWith("organisation."))
	);

	const named = (keys: string[]) =>
		keys.includes("*")
			? "Everything"
			: `${keys.length} ${keys.length === 1 ? "permission" : "permissions"}`;

	return (
		<section className="space-y-3">
			<div className="flex items-center justify-between gap-2">
				<div>
					<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">Roles</h3>
					<p className="text-xs text-stone-500 dark:text-stone-400">
						What each role may do. Give people a role from the members list.
					</p>
				</div>
				<Button
					size="sm"
					onClick={() => {
						setEditing(undefined);
						setOpen(true);
					}}
				>
					<Plus className="mr-1.5 h-3.5 w-3.5" />
					New role
				</Button>
			</div>

			<div className="rounded-lg border border-stone-200 p-3 dark:border-stone-800">
				<h4 className="text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">New people</h4>
				<div className="mt-2 flex flex-wrap items-center gap-4">
					<label className="flex items-center gap-2 text-sm">
						<span className="text-stone-700 dark:text-stone-300">Start them on</span>
						<Select
							value={data.defaults.defaultRoleId || assignable[0]?.id || ""}
							onValueChange={(value) => saveDefaults({ defaultRoleId: value })}
						>
							<SelectTrigger className="h-8 w-[200px] text-xs">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{assignable.map((role) => (
									<SelectItem key={role.id} value={role.id} className="text-xs">
										{role.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</label>
					<label className="flex items-center gap-2 text-sm">
						<span className="text-stone-700 dark:text-stone-300">Joining</span>
						<Select
							value={data.defaults.memberProvisioning}
							onValueChange={(value) => saveDefaults({ memberProvisioning: value })}
						>
							<SelectTrigger className="h-8 w-[260px] text-xs">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="manual" className="text-xs">
									By invitation only
								</SelectItem>
								<SelectItem value="automatic" className="text-xs">
									Anyone your identity provider signs in
								</SelectItem>
							</SelectContent>
						</Select>
					</label>
				</div>
				<p className="mt-1.5 text-xs text-stone-500 dark:text-stone-400">
					{data.defaults.memberProvisioning === "automatic"
						? "Anybody your identity provider authenticates becomes a member with that role, without an invitation."
						: "People join only when somebody invites them."}{" "}
					A role that manages the organisation cannot be the default.
				</p>
			</div>

			<div className="overflow-x-auto rounded-lg border border-stone-200 dark:border-stone-800">
				<table className="w-full text-left text-sm">
					<thead className="text-xs text-stone-500 dark:text-stone-400">
						<tr className="border-b border-stone-200 dark:border-stone-800">
							<th className="px-3 py-2 font-medium">Role</th>
							<th className="px-3 py-2 font-medium">Allows</th>
							<th className="px-3 py-2 font-medium">People</th>
							<th className="px-3 py-2" />
						</tr>
					</thead>
					<tbody className="text-stone-800 dark:text-stone-200">
						{data.roles.map((role) => (
							<tr key={role.id} className="border-b border-stone-100 align-top last:border-0 dark:border-stone-800/60">
								<td className="px-3 py-2">
									<div className="flex items-center gap-1.5 font-medium">
										{role.isSystem ? <ShieldCheck className="h-3.5 w-3.5 text-stone-400" /> : null}
										{role.name}
									</div>
									{role.description ? <div className="text-xs text-stone-500 dark:text-stone-400">{role.description}</div> : null}
								</td>
								<td className="px-3 py-2 text-stone-600 dark:text-stone-300">{named(role.permissions)}</td>
								<td className="px-3 py-2 tabular-nums">{role.members || "—"}</td>
								<td className="px-3 py-2 text-right">
									{role.isSystem ? (
										<span className="inline-flex items-center gap-1 text-xs text-stone-400">
											<Lock className="h-3 w-3" />
											Provided
										</span>
									) : (
										<div className="flex justify-end gap-1">
											<Button
												size="sm"
												variant="ghost"
												className="h-7 text-xs"
												onClick={() => {
													setEditing(role);
													setOpen(true);
												}}
											>
												Edit
											</Button>
											<Button size="sm" variant="ghost" className="h-7 w-7 p-0 text-destructive" onClick={() => remove(role)}>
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

			<RoleDialog open={open} role={editing} catalog={data.catalog} onClose={() => setOpen(false)} onSaved={load} />
		</section>
	);
}
