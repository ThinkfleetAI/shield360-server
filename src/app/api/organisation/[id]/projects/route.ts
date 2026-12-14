import {
	createOrganisationProject,
	getCurrentProjectForOrganisation,
} from "@/lib/organisation";
import prisma from "@/lib/prisma";
import { getCurrentUser } from "@/lib/session";
import asaw from "@/utils/asaw";
import getMessage from "@/constants/messages";
// SHIELD: audited, and refused while a self-hosted licence is read-only.
import { withAudit } from "@/lib/audit/route";
// SHIELD: auditor access.
import { AUDITOR_ROLE_KEY } from "@/lib/rbac/catalog";
import { isPlanLimitError, planLimitResponse } from "@/lib/billing/limits";
import { withResolvedParams } from "@/lib/next/route-params";

async function readJson(request: Request) {
	try {
		return await request.json();
	} catch {
		return null;
	}
}

async function GETRoute(
	_request: Request,
	{ params }: { params: { id: string } }
) {
	const messages = getMessage();
	const user = await getCurrentUser();
	if (!user) return Response.json(messages.UNAUTHORIZED_USER, { status: 401 });

	const membership = await prisma.organisationUser.findUnique({
		where: {
			organisationId_userId: {
				organisationId: params.id,
				userId: user.id,
			},
		},
		// SHIELD: auditor access — the role and environment, below.
		select: { id: true, role: true, scopeDatabaseConfigId: true, accessExpiresAt: true },
	});

	if (!membership) return Response.json(messages.ORGANISATION_NOT_FOUND, { status: 404 });

	const [currentProjectErr, currentProject] = await asaw(
		getCurrentProjectForOrganisation(params.id)
	);
	if (currentProjectErr) return Response.json(currentProjectErr, { status: 400 });

	// SHIELD: auditor access — an Auditor sees only the project of their environment.
	let auditorProject: string | undefined;
	if (membership.role === AUDITOR_ROLE_KEY) {
		// None at all once their access has ended.
		const { auditorAccessEnded } = await import("@/lib/auditor/policy");
		const scope = membership.scopeDatabaseConfigId && !auditorAccessEnded(membership)
			? await prisma.databaseConfig.findUnique({ where: { id: membership.scopeDatabaseConfigId }, select: { projectId: true } })
			: null;
		auditorProject = scope?.projectId ?? "";
	}

	const projects = await prisma.project.findMany({
		where: { organisationId: params.id, ...(auditorProject !== undefined ? { id: auditorProject } : {}) },
		orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
	});

	return Response.json(
		projects.map((project) => ({
			...project,
			isCurrent: project.id === currentProject?.id,
		}))
	);
}

async function POSTHandler(
	request: Request,
	{ params }: { params: { id: string } }
) {
	const messages = getMessage();
	const user = await getCurrentUser();
	if (!user) return Response.json(messages.UNAUTHORIZED_USER, { status: 401 });

	const membership = await prisma.organisationUser.findUnique({
		where: {
			organisationId_userId: {
				organisationId: params.id,
				userId: user.id,
			},
		},
		select: { id: true },
	});

	if (!membership) return Response.json(messages.ORGANISATION_NOT_FOUND, { status: 404 });

	const formData = await readJson(request);
	const name = formData?.name?.trim();

	if (!name) return Response.json(messages.PROJECT_NAME_REQUIRED, { status: 400 });
	if (name.length > 120) {
		return Response.json(messages.PROJECT_NAME_LENGTH_ERROR, {
			status: 400,
		});
	}

	const [err, project] = await asaw(createOrganisationProject(params.id, name));
	// SHIELD: plans — over the hosted plan's project limit answers 402.
	if (isPlanLimitError(err)) return planLimitResponse(err);
	if (err) return Response.json(err, { status: 400 });

	return Response.json(project);
}

// SHIELD: audited; refused while a self-hosted licence is read-only (withAudit).
export const POST = withResolvedParams(withAudit(POSTHandler));

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
