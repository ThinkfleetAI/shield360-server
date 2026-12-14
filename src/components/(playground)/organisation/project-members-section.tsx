"use client";

import { useCallback, useEffect, useState } from "react";
import { Crown, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";
import { escapeEmailForDisplay } from "@/utils/string";

// SHIELD: project roles — who is in this project and the role each holds here.
// Presentation only: the server decides who may change a role, and what a
// project role may grant.

type ProjectMember = {
	userId: string;
	name: string | null;
	email: string | null;
	organisationRole: { id: string | null; key: string; name: string };
	projectRoleId: string | null;
	isOwner: boolean;
};

type RoleOption = { id: string; key: string; name: string };

/** The select's value for "use the organisation role"; never a role id. */
const INHERIT = "__inherit__";

export default function ProjectMembersSection({ projectId }: { projectId: string }) {
	const messages = getMessage();
	const [members, setMembers] = useState<ProjectMember[]>([]);
	const [roles, setRoles] = useState<RoleOption[]>([]);
	const [canManage, setCanManage] = useState(false);
	const [state, setState] = useState<"loading" | "ready" | "error">("loading");
	const [saving, setSaving] = useState<string | null>(null);

	const load = useCallback(async () => {
		setState("loading");
		try {
			const response = await fetch(`/api/organisation/projects/${encodeURIComponent(projectId)}/members`, {
				headers: getRequestHeaders({}),
			});
			const body = await response.json().catch(() => ({}));
			if (!response.ok) throw new Error(body?.err || messages.PROJECT_ROLES_LOAD_FAILED);
			setMembers(body?.data?.members || []);
			setRoles(body?.data?.roles || []);
			setCanManage(!!body?.data?.canManage);
			setState("ready");
		} catch {
			setState("error");
		}
	}, [projectId, messages.PROJECT_ROLES_LOAD_FAILED]);

	useEffect(() => {
		// Reloaded whenever the project changes, so a switch never shows the
		// previous project's roles.
		setMembers([]);
		void load();
	}, [load]);

	const assign = async (userId: string, value: string) => {
		setSaving(userId);
		try {
			const response = await fetch(
				`/api/organisation/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}/role`,
				{
					method: "PUT",
					headers: getRequestHeaders({ "Content-Type": "application/json" }),
					body: JSON.stringify({ roleId: value === INHERIT ? null : value }),
				}
			);
			const body = await response.json().catch(() => ({}));
			if (!response.ok) throw new Error(body?.err || messages.OPERATION_FAILED);
			toast.success(messages.PROJECT_ROLE_UPDATED);
			await load();
		} catch (error) {
			toast.error(error instanceof Error ? error.message : messages.OPERATION_FAILED);
		} finally {
			setSaving(null);
		}
	};

	return (
		<section className="border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-950">
			<div className="border-b border-stone-200 pb-3 dark:border-stone-800">
				<p className="text-xs uppercase tracking-wide text-muted-foreground">{messages.PROJECT_ROLES_TITLE}</p>
				<p className="mt-1 max-w-3xl text-sm text-muted-foreground">{messages.PROJECT_ROLES_DESCRIPTION}</p>
				{state === "ready" && !canManage ? (
					<p className="mt-1 text-xs text-muted-foreground">{messages.PROJECT_ROLES_READ_ONLY}</p>
				) : null}
			</div>
			{state === "loading" ? (
				<div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
					<Loader2 className="h-4 w-4 animate-spin" />
					{messages.PROJECT_ROLES_LOADING}
				</div>
			) : state === "error" ? (
				<p className="py-6 text-sm text-destructive">{messages.PROJECT_ROLES_LOAD_FAILED}</p>
			) : members.length === 0 ? (
				<p className="py-6 text-sm text-muted-foreground">{messages.PROJECT_ROLES_EMPTY}</p>
			) : (
				<Table>
					<TableHeader className="bg-stone-200/50 text-stone-500 dark:bg-stone-800 dark:text-stone-400">
						<TableRow className="text-xs">
							<TableHead className="h-8 pl-2">{messages.PROJECT_ROLES_MEMBER}</TableHead>
							<TableHead className="h-8">{messages.PROJECT_ROLES_ORGANISATION_ROLE}</TableHead>
							<TableHead className="h-8">{messages.PROJECT_ROLES_PROJECT_ROLE}</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{members.map((member) => {
							const email = member.email ? escapeEmailForDisplay(member.email) : "";
							const projectRole = roles.find((role) => role.id === member.projectRoleId);
							return (
								<TableRow key={member.userId} className="text-sm">
									<TableCell className="py-2 pl-2">
										<p className="font-medium">{member.name || email}</p>
										{member.name && email ? <p className="text-xs text-muted-foreground">{email}</p> : null}
									</TableCell>
									<TableCell className="py-2">
										<Badge variant="outline" className="h-5 px-2 text-xs">
											{member.organisationRole.name}
										</Badge>
									</TableCell>
									<TableCell className="py-2">
										{member.isOwner ? (
											<Badge variant="secondary" className="h-5 px-2 text-xs">
												<Crown className="mr-1 h-3 w-3" />
												{messages.PROJECT_ROLES_OWNER_FULL_ACCESS}
											</Badge>
										) : canManage ? (
											<Select
												value={member.projectRoleId || INHERIT}
												disabled={saving === member.userId}
												onValueChange={(value) => assign(member.userId, value)}
											>
												<SelectTrigger className="h-7 w-auto text-xs">
													<SelectValue />
												</SelectTrigger>
												<SelectContent>
													<SelectItem value={INHERIT} className="text-xs">
														{messages.PROJECT_ROLES_INHERIT}
													</SelectItem>
													{roles
														.filter((role) => role.key !== "owner")
														.map((role) => (
															<SelectItem key={role.id} value={role.id} className="text-xs">
																{role.name}
															</SelectItem>
														))}
												</SelectContent>
											</Select>
										) : (
											<Badge variant="outline" className="h-5 px-2 text-xs">
												{projectRole?.name || messages.PROJECT_ROLES_INHERIT}
											</Badge>
										)}
									</TableCell>
								</TableRow>
							);
						})}
					</TableBody>
				</Table>
			)}
		</section>
	);
}
