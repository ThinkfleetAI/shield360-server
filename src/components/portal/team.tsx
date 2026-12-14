"use client";

import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { portalApi, usePortalData } from "@/components/portal/api";
import { PORTAL_SELECT, PortalEmpty, PortalFailed, PortalField, PortalLoading, PortalPanel } from "@/components/portal/states";
import { PORTAL_ROLES, type PortalUserView } from "@/lib/portal/types";
import PortalSsoStatus from "@/components/portal/sso-status";

// SHIELD: customer portal — Team. Everyone sees who has access; owners invite
// people, change roles and disable people. Presentation only: the API refuses
// a member who tries (lib/portal/access.ts, { owner: true }).

function InviteForm({ onInvited }: { onInvited: () => void }) {
	const m = getMessage();
	const [email, setEmail] = useState("");
	const [name, setName] = useState("");
	const [role, setRole] = useState<string>("member");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		setError(null);
		try {
			const result = await portalApi<{ emailed: boolean }>("/api/portal/team", { method: "POST", json: { email, name, role } });
			if (result.emailed) toast.success(m.PORTAL_TEAM_INVITED);
			else toast.warning(m.PORTAL_TEAM_INVITE_NOT_EMAILED);
			setEmail("");
			setName("");
			onInvited();
		} catch (err) {
			setError(err instanceof Error ? err.message : m.PORTAL_LOAD_FAILED);
		} finally {
			setBusy(false);
		}
	};
	return (
		<form onSubmit={submit} className="grid grid-cols-1 gap-3 md:grid-cols-4" noValidate>
			<PortalField label={m.PORTAL_EMAIL_LABEL} htmlFor="portal-invite-email">
				<Input id="portal-invite-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
			</PortalField>
			<PortalField label={m.PORTAL_NAME_LABEL} htmlFor="portal-invite-person">
				<Input id="portal-invite-person" value={name} onChange={(e) => setName(e.target.value)} />
			</PortalField>
			<PortalField label={m.PORTAL_TEAM_ROLE} htmlFor="portal-invite-role">
				<select id="portal-invite-role" className={PORTAL_SELECT} value={role} onChange={(e) => setRole(e.target.value)}>
					{PORTAL_ROLES.map((value) => (
						<option key={value} value={value}>
							{m.PORTAL_ROLE_NAME(value)}
						</option>
					))}
				</select>
			</PortalField>
			<div className="flex items-end">
				<Button type="submit" disabled={busy || !email}>
					{busy ? m.PORTAL_WORKING : m.PORTAL_TEAM_INVITE}
				</Button>
			</div>
			{error ? (
				<div className="md:col-span-4">
					<PortalFailed message={error} />
				</div>
			) : null}
		</form>
	);
}

export default function PortalTeam({ owner, selfId }: { owner: boolean; selfId: string }) {
	const m = getMessage();
	const [load, reload] = usePortalData<PortalUserView[]>("/api/portal/team");
	const update = async (user: PortalUserView, change: { role?: string; status?: string }) => {
		try {
			await portalApi(`/api/portal/team/${encodeURIComponent(user.id)}`, { method: "PATCH", json: change });
			reload();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.PORTAL_LOAD_FAILED);
		}
	};
	return (
		<>
			<div>
				<h1 className="text-2xl font-semibold text-stone-900 dark:text-stone-100">{m.PORTAL_NAV_TEAM}</h1>
				<p className="mt-1 text-sm text-stone-600 dark:text-stone-400">{owner ? m.PORTAL_TEAM_DESCRIPTION_OWNER : m.PORTAL_TEAM_DESCRIPTION_MEMBER}</p>
			</div>
			{owner ? (
				<PortalPanel title={m.PORTAL_TEAM_INVITE_TITLE}>
					<InviteForm onInvited={reload} />
				</PortalPanel>
			) : null}
			<PortalPanel title={m.PORTAL_TEAM_PEOPLE}>
				{load.state === "loading" ? (
					<PortalLoading />
				) : load.state === "error" ? (
					<PortalFailed message={load.message} onRetry={reload} />
				) : !load.data.length ? (
					<PortalEmpty>{m.PORTAL_TEAM_EMPTY}</PortalEmpty>
				) : (
					<ul className="divide-y divide-stone-100 dark:divide-stone-800">
						{load.data.map((user) => (
							<li key={user.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
								<div className="min-w-0">
									<div className="text-sm font-medium text-stone-900 dark:text-stone-100">{user.name || user.email}</div>
									<div className="text-xs text-stone-500 dark:text-stone-400">
										{user.email} · {m.PORTAL_ROLE_NAME(user.role)} · {m.PORTAL_USER_STATUS(user.status)}
									</div>
								</div>
								{owner && user.id !== selfId ? (
									<div className="flex gap-2">
										<select
											aria-label={m.PORTAL_TEAM_ROLE}
											className={`${PORTAL_SELECT} w-32`}
											value={user.role}
											onChange={(e) => update(user, { role: e.target.value })}
										>
											{PORTAL_ROLES.map((value) => (
												<option key={value} value={value}>
													{m.PORTAL_ROLE_NAME(value)}
												</option>
											))}
										</select>
										<Button size="sm" variant="outline" onClick={() => update(user, { status: user.status === "disabled" ? "active" : "disabled" })}>
											{user.status === "disabled" ? m.PORTAL_TEAM_ENABLE : m.PORTAL_TEAM_DISABLE}
										</Button>
									</div>
								) : null}
							</li>
						))}
					</ul>
				)}
			</PortalPanel>
			{/* SHIELD: portal SSO — owners see the customer's single sign-on status. */}
			{owner ? <PortalSsoStatus /> : null}
		</>
	);
}
