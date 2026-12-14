import { createHash } from "crypto";
import prisma from "@/lib/prisma";
import { systemRole } from "@/lib/rbac/catalog";
import { allows, grantsOf } from "@/lib/rbac/permissions";
import { ACTIONS, type Delegator, type ToolAction } from "./types";

// SHIELD: agent authorization — on-behalf-of access.
//
// An agent acting for a person names them (the MCP gateway's
// X-Shield360-On-Behalf-Of header, the check API's onBehalfOf). When the
// person is a member of the environment's organisation, Shield360 knows what
// they may have an agent do — the agent_delegation.read / .write / .delete
// permissions of their organisation role — and a decision is the
// intersection of that and the agent's own grants. A person it does not know
// is recorded by a one-way reference, never by the address given, and the
// agent's grants alone decide (unless its profile requires a known person).

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,253}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A one-way reference to a person Shield360 does not know: the same person gives the same reference. */
export function delegatorRef(label: string): string {
	return `ref_${createHash("sha256").update(label.trim().toLowerCase()).digest("hex").slice(0, 16)}`;
}

/** What an organisation role lets agents do for its holder. */
export function delegatedActions(permissions: Iterable<string>): ToolAction[] {
	const grants = Array.from(permissions);
	return ACTIONS.filter((action) => allows(grants, `agent_delegation.${action}`));
}

async function organisationOf(tenantId: string): Promise<string | null> {
	const config = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { project: { select: { organisationId: true } } } });
	return config?.project?.organisationId ?? null;
}

/**
 * The person named as the one an agent acts for, resolved in the
 * environment's organisation. Null when nobody is named; a Delegator with no
 * user id when the name is not a member.
 */
export async function resolveDelegator(tenantId: string, raw: string | null | undefined): Promise<Delegator | null> {
	const label = (raw || "").trim().slice(0, 320);
	if (!label) return null;
	const unknown: Delegator = { label, userId: null, actions: [] };
	if (!EMAIL.test(label) && !ID.test(label)) return unknown;
	const organisationId = await organisationOf(tenantId);
	if (!organisationId) return unknown;
	const user = EMAIL.test(label)
		? await prisma.user.findFirst({ where: { email: { equals: label, mode: "insensitive" } }, select: { id: true } })
		: await prisma.user.findUnique({ where: { id: label }, select: { id: true } });
	if (!user) return unknown;
	const membership = await prisma.organisationUser.findUnique({
		where: { organisationId_userId: { organisationId, userId: user.id } },
		select: { roleId: true, role: true },
	});
	if (!membership) return unknown;
	let permissions: string[] = [];
	if (membership.roleId) {
		const role = await prisma.role.findUnique({ where: { id: membership.roleId }, select: { key: true, permissions: true, organisationId: true, isSystem: true } });
		if (role && (role.isSystem || role.organisationId === organisationId)) permissions = grantsOf(role);
	} else {
		permissions = (systemRole(membership.role) || systemRole("member"))?.permissions ?? [];
	}
	// An Auditor never has agents act for them.
	if (membership.role === "auditor") permissions = [];
	return { label, userId: user.id, actions: delegatedActions(permissions) };
}
