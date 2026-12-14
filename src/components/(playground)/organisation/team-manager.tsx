"use client";

/**
 * SHIELD: invitations with a role — Settings → Team for the hosted edition.
 *
 * Shield360's own members and invitations, with the role each one has and
 * the role an invitation joins with. Base316's team component (which this
 * replaces here) has no roles: everybody it invited joined on the tenant's
 * default, which was Owner. What a person may do in Shield360 is its own
 * roles (lib/rbac/roles.ts), so that is what this screen grants.
 *
 * Every change goes through the existing routes, which enforce who may do
 * it: inviting and changing roles need organisation.members, and only an
 * owner may make somebody an owner. A viewer without that permission sees the
 * list read-only.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import getMessage from "@/constants/messages";

type Role = { id: string; key: string; name: string; isSystem: boolean };
type Member = { id: string; email: string; name: string | null; role: string; roleId: string | null; isCreator?: boolean };
type Invite = { id: string; email: string; invitedAt: string; roleId: string | null; role: string };

/** Roles given by their own invitations, never picked here. */
const FIXED = new Set(["auditor", "provider"]);
const SELECT =
	"rounded-md border border-stone-300 bg-white px-2 py-1 text-sm text-stone-900 disabled:opacity-60 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100";
const LINK = "text-sm font-medium text-red-600 hover:underline disabled:opacity-50 dark:text-red-400";

async function json(url: string, init?: RequestInit) {
	const res = await fetch(url, { ...init, headers: { "content-type": "application/json", ...(init?.headers || {}) } });
	const body = await res.json().catch(() => null);
	return { ok: res.ok, status: res.status, body };
}

const errorOf = (body: unknown, fallback: string) =>
	(body && typeof body === "object" && "err" in body && typeof (body as { err: unknown }).err === "string" ? (body as { err: string }).err : null) ||
	(typeof body === "string" ? body : null) ||
	fallback;

export default function TeamManager({ organisationId, currentUserId }: { organisationId: string; currentUserId: string }) {
	const m = getMessage();
	const [members, setMembers] = useState<Member[]>([]);
	const [invites, setInvites] = useState<Invite[]>([]);
	const [roles, setRoles] = useState<Role[]>([]);
	const [defaultRoleId, setDefaultRoleId] = useState<string | null>(null);
	const [canManage, setCanManage] = useState(false);
	const [loading, setLoading] = useState(true);
	const [failed, setFailed] = useState(false);
	const [email, setEmail] = useState("");
	const [inviteRoleId, setInviteRoleId] = useState("");
	const [busy, setBusy] = useState(false);

	const load = useCallback(async () => {
		const [team, roleList] = await Promise.all([json(`/api/organisation/${organisationId}/members`), json("/api/organisation/roles")]);
		if (!team.ok) {
			setFailed(true);
			setLoading(false);
			return;
		}
		setMembers(team.body?.members || []);
		setInvites(team.body?.pendingInvites || []);
		// The roles list needs organisation.members: without it the screen is read-only.
		if (roleList.ok) {
			setRoles(roleList.body?.data?.roles || []);
			setDefaultRoleId(roleList.body?.data?.defaults?.defaultRoleId ?? null);
			setCanManage(true);
		} else {
			setCanManage(false);
		}
		setFailed(false);
		setLoading(false);
	}, [organisationId]);

	useEffect(() => {
		void load();
	}, [load]);

	const me = members.find((x) => x.id === currentUserId);
	const iAmOwner = me?.role === "owner";
	// What may be granted here: not the fixed roles, and Owner only by an owner.
	const grantable = useMemo(() => roles.filter((r) => !FIXED.has(r.key) && (r.key !== "owner" || iAmOwner)), [roles, iAmOwner]);
	const roleName = (roleId: string | null, legacy: string) =>
		roles.find((r) => r.id === roleId)?.name || roles.find((r) => r.key === legacy)?.name || legacy;
	const fallbackRoleId = defaultRoleId || roles.find((r) => r.key === "member")?.id || "";

	// SHIELD: React 19 — the role in effect is derived, not copied in by an
	// effect, so the select shows the default role from the first render.
	const effectiveRoleId = inviteRoleId || fallbackRoleId;

	const invite = async () => {
		const address = email.trim();
		if (!address || busy) return;
		setBusy(true);
		const res = await json(`/api/organisation/${organisationId}/invite`, {
			method: "POST",
			body: JSON.stringify({ emails: [address], roleId: effectiveRoleId || null }),
		});
		setBusy(false);
		const result = Array.isArray(res.body?.results) ? res.body.results[0] : null;
		if (!res.ok || result?.error) {
			toast.error(result?.error || errorOf(res.body, m.TEAM_INVITE_FAILED));
			return;
		}
		toast.success(result?.result?.added ? m.TEAM_MEMBER_ADDED(address) : m.TEAM_INVITED(address));
		setEmail("");
		await load();
	};

	const changeRole = async (member: Member, roleId: string) => {
		const res = await json(`/api/organisation/members/${member.id}/role`, { method: "PUT", body: JSON.stringify({ roleId }) });
		if (!res.ok) toast.error(errorOf(res.body, m.TEAM_ROLE_FAILED));
		else toast.success(m.MEMBER_ROLE_UPDATED);
		await load();
	};

	const remove = async (member: Member) => {
		const res = await json(`/api/organisation/${organisationId}/members/${member.id}`, { method: "DELETE" });
		if (!res.ok) toast.error(errorOf(res.body, m.TEAM_REMOVE_FAILED));
		await load();
	};

	const cancel = async (inv: Invite) => {
		const res = await json(`/api/organisation/invitation/${inv.id}?cancel=true`, { method: "DELETE" });
		if (!res.ok) toast.error(errorOf(res.body, m.TEAM_CANCEL_FAILED));
		await load();
	};

	if (loading) return <p className="text-sm text-stone-500 dark:text-stone-400">{m.TEAM_LOADING}</p>;
	if (failed) {
		return (
			<div className="space-y-2 text-sm" role="alert">
				<p className="text-red-600 dark:text-red-400">{m.TEAM_LOAD_FAILED}</p>
				<button type="button" className="font-medium underline" onClick={() => void load()}>
					{m.TEAM_RETRY}
				</button>
			</div>
		);
	}

	return (
		<div className="space-y-6">
			<section aria-labelledby="team-members">
				<h2 id="team-members" className="mb-2 text-sm font-semibold text-stone-900 dark:text-stone-100">
					{m.TEAM_MEMBERS_TITLE}
				</h2>
				<ul className="divide-y divide-stone-200 dark:divide-stone-800">
					{members.map((member) => {
						const fixed = FIXED.has(member.role);
						// Changing an owner needs an owner; the server keeps the last owner too.
						const editable = canManage && !fixed && (member.role !== "owner" || iAmOwner);
						const isMe = member.id === currentUserId;
						return (
							<li key={member.id} className="flex flex-wrap items-center justify-between gap-2 py-2" data-testid="team-member">
								<div className="min-w-0">
									<p className="truncate text-sm font-medium text-stone-900 dark:text-stone-100">{member.name || member.email}</p>
									<p className="truncate text-xs text-stone-500 dark:text-stone-400">
										{member.email}
										{isMe ? ` · ${m.TEAM_YOU}` : ""}
									</p>
								</div>
								<div className="flex items-center gap-3">
									{editable ? (
										<select
											aria-label={m.TEAM_ROLE_FOR(member.email)}
											className={SELECT}
											value={member.roleId || roles.find((r) => r.key === member.role)?.id || ""}
											onChange={(e) => void changeRole(member, e.target.value)}
										>
											{grantable.map((r) => (
												<option key={r.id} value={r.id}>
													{r.name}
												</option>
											))}
										</select>
									) : (
										<span className="text-sm text-stone-700 dark:text-stone-300">{roleName(member.roleId, member.role)}</span>
									)}
									{canManage && !isMe && !member.isCreator ? (
										<button type="button" className={LINK} onClick={() => void remove(member)} aria-label={m.TEAM_REMOVE(member.email)}>
											{m.TEAM_REMOVE_SHORT}
										</button>
									) : null}
								</div>
							</li>
						);
					})}
				</ul>
			</section>

			{invites.length > 0 ? (
				<section aria-labelledby="team-invites">
					<h2 id="team-invites" className="mb-2 text-sm font-semibold text-stone-900 dark:text-stone-100">
						{m.TEAM_INVITES_TITLE}
					</h2>
					<ul className="divide-y divide-stone-200 dark:divide-stone-800">
						{invites.map((inv) => (
							<li key={inv.id} className="flex flex-wrap items-center justify-between gap-2 py-2" data-testid="team-invite">
								<p className="truncate text-sm text-stone-900 dark:text-stone-100">{inv.email}</p>
								<div className="flex items-center gap-3">
									<span className="text-sm text-stone-700 dark:text-stone-300">
										{FIXED.has(inv.role) ? roleName(null, inv.role) : roleName(inv.roleId || fallbackRoleId, "member")}
									</span>
									{canManage ? (
										<button type="button" className={LINK} onClick={() => void cancel(inv)} aria-label={m.TEAM_CANCEL_INVITE(inv.email)}>
											{m.TEAM_CANCEL_SHORT}
										</button>
									) : null}
								</div>
							</li>
						))}
					</ul>
				</section>
			) : null}

			{canManage ? (
				<form
					className="space-y-2"
					onSubmit={(e) => {
						e.preventDefault();
						void invite();
					}}
				>
					<label htmlFor="team-invite-email" className="block text-sm font-medium text-stone-700 dark:text-stone-300">
						{m.TEAM_INVITE_LABEL}
					</label>
					<div className="flex flex-wrap gap-2">
						<input
							id="team-invite-email"
							type="email"
							autoComplete="off"
							placeholder="colleague@example.com"
							value={email}
							onChange={(e) => setEmail(e.target.value)}
							className={`${SELECT} min-w-56 flex-1`}
						/>
						<select
							aria-label={m.TEAM_INVITE_ROLE}
							className={SELECT}
							value={effectiveRoleId}
							onChange={(e) => setInviteRoleId(e.target.value)}
						>
							{grantable.map((r) => (
								<option key={r.id} value={r.id}>
									{r.name}
								</option>
							))}
						</select>
						<button
							type="submit"
							disabled={busy || !email.trim()}
							className="rounded-md bg-orange-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-orange-700 disabled:opacity-50"
						>
							{m.TEAM_INVITE_BUTTON}
						</button>
					</div>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.TEAM_INVITE_HINT}</p>
				</form>
			) : (
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.TEAM_READ_ONLY}</p>
			)}
		</div>
	);
}
