import prisma from "@/lib/prisma";
import { writeAuditEvent } from "@/lib/audit/record";
import { base316Config, usesBase316 } from "@/lib/base316/config";

// SHIELD: plans — the signed-in person's own Base316 teams, mirrored into
// Shield360 memberships when the webhook did not do it.
//
// Joining a team happens in Base316; Shield360 hears about it through the
// organization.member_added webhook (membership.ts). When that delivery never
// arrives — the endpoint was not configured, the secret was wrong, a retry
// ran out — the person has joined in Base316 and is stranded on onboarding
// with no organisation in Shield360. This asks Base316 which teams the person
// belongs to, with their own session, and adds the memberships Shield360 is
// missing, under the same seat rule as the webhook.
//
// A team counts only when it is the very tenant Shield360 linked to the
// organisation (organisation_plans.base316OrganizationId, set by our server
// with the secret key) and that tenant's external id is the organisation's id.
// Neither can be set from a browser, so a team somebody made themselves can
// never claim an organisation.

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const TIMEOUT_MS = 5_000;

type Team = { id: string; name: string; externalId: string | null; role?: unknown };

export type MembershipSyncOutcome =
	| { organisationId: string; name: string; result: "joined" }
	| { organisationId: string; name: string; result: "already-member" }
	| { organisationId: string; name: string; result: "over-seats"; allowed?: number };

/** The person's Base316 teams, read with their own session. Empty when it cannot be read. */
async function myTeams(sessionToken: string): Promise<Team[]> {
	const { apiUrl, publishableKey } = base316Config();
	const response = await fetch(`${apiUrl}/v1/me/organizations`, {
		headers: { authorization: `Bearer ${publishableKey}`, "x-base316-session": sessionToken },
		cache: "no-store",
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	if (!response.ok) return [];
	const body = (await response.json().catch(() => null)) as { data?: unknown } | null;
	if (!Array.isArray(body?.data)) return [];
	return body.data.flatMap((team: Record<string, unknown>) =>
		typeof team?.id === "string" && ID.test(team.id) && typeof team.externalId === "string" && ID.test(team.externalId)
			? [{ id: team.id, name: typeof team.name === "string" ? team.name : "", externalId: team.externalId, role: team.role }]
			: []
	);
}

/**
 * Add the signed-in person to every Shield360 organisation whose linked
 * Base316 tenant lists them, as the webhook would have. Returns what happened
 * for each such organisation; never throws.
 */
export async function syncOwnMemberships(user: { id: string; email: string }, sessionToken: string): Promise<MembershipSyncOutcome[]> {
	if (!usesBase316() || !sessionToken) return [];
	const teams = await myTeams(sessionToken).catch(() => [] as Team[]);
	if (!teams.length) return [];

	const plans = await prisma.organisationPlan.findMany({
		where: { organisationId: { in: teams.map((t) => t.externalId!) } },
		select: { organisationId: true, base316OrganizationId: true, organisation: { select: { name: true } } },
	});
	const email = user.email.trim().toLowerCase();
	const out: MembershipSyncOutcome[] = [];

	for (const team of teams) {
		const plan = plans.find((p) => p.organisationId === team.externalId);
		// Only the tenant our server linked to this organisation counts.
		if (!plan || plan.base316OrganizationId !== team.id) continue;
		const organisationId = plan.organisationId;
		const name = plan.organisation?.name || team.name;

		const member = await prisma.organisationUser.findUnique({
			where: { organisationId_userId: { organisationId, userId: user.id } },
			select: { id: true },
		});
		if (member) {
			out.push({ organisationId, name, result: "already-member" });
			continue;
		}

		const invited = await prisma.organisationInvitedUser.findUnique({
			where: { organisationId_email: { organisationId, email } },
			select: { id: true, roleId: true },
		});
		// An outstanding invitation already holds the seat (as in the webhook).
		const { checkPlanLimit } = await import("@/lib/billing/limits");
		const overSeats = await checkPlanLimit(organisationId, "seats", invited ? 0 : 1);
		if (overSeats) {
			await writeAuditEvent(
				{
					category: "change",
					action: "organisation.member.sync",
					outcome: "denied",
					targetType: "organisation",
					targetId: organisationId,
					metadata: { source: "base316-self-sync", reason: "seats", allowed: overSeats.allowed, userId: user.id },
				},
				{ actorType: "system", organisationId }
			).catch(() => undefined);
			out.push({ organisationId, name, result: "over-seats", allowed: overSeats.allowed });
			continue;
		}

		// SHIELD: workspaces — the role Base316 gives them there, ahead of the invitation's (role-assignment.ts).
		const { base316RoleKey, roleForBase316Key } = await import("@/lib/base316/role-assignment");
		const named = await roleForBase316Key(organisationId, base316RoleKey(team.role)).catch(() => null);
		const { addOrganisationMemberAsSystem } = await import("@/lib/organisation");
		await addOrganisationMemberAsSystem(organisationId, user.id, named?.id ?? invited?.roleId);
		if (invited) await prisma.organisationInvitedUser.delete({ where: { id: invited.id } }).catch(() => undefined);
		await writeAuditEvent(
			{
				category: "change",
				action: "organisation.member.add",
				outcome: "success",
				targetType: "organisation",
				targetId: organisationId,
				metadata: { source: "base316-self-sync", userId: user.id },
			},
			{ actorType: "system", organisationId }
		).catch(() => undefined);
		out.push({ organisationId, name, result: "joined" });
	}
	return out;
}
