import { isCloudEdition } from "@/lib/edition";

// Plan limits: the neutral extension point shared code calls before it adds a
// member, a project or a device.
//
// Only the hosted SaaS has plans. Everywhere else — the community edition, a
// self-hosted enterprise install — every check answers "no limit" without
// loading any billing code, so an installed deployment is never capped by a
// plan it never bought.

/**
 * What can be capped. Feature-agnostic keys, not plan names. SHIELD:
 * security-first pricing — servers (hosts), monitored mailboxes and AI agents
 * are capped on Free only; paid plans are billed for them instead.
 */
export type LimitedResource = "seats" | "projects" | "devices" | "hosts" | "mailboxes" | "aiAgents";

/** SHIELD: security-first pricing — the covered resources: capped on Free, never refused on a paid plan. */
export const COVERED_RESOURCES: readonly LimitedResource[] = Object.freeze(["devices", "hosts", "mailboxes", "aiAgents"] as LimitedResource[]);

export type LimitDenial = {
	resource: LimitedResource;
	/** What the plan allows. */
	allowed: number;
	/** What is in use now, before the addition. */
	used: number;
};

/** Thrown by library code so a route can answer 402 with an upgrade prompt. */
export class PlanLimitError extends Error {
	readonly upgrade = true;
	constructor(
		readonly denial: LimitDenial,
		message: string
	) {
		super(message);
		this.name = "PlanLimitError";
	}
}

export function isPlanLimitError(error: unknown): error is PlanLimitError {
	return error instanceof PlanLimitError || (error as { name?: string } | null)?.name === "PlanLimitError";
}

/**
 * Whether `adding` more of `resource` would exceed the organisation's plan.
 * Null means it may go ahead. `adding` 0 asks whether it is already over —
 * after a downgrade, say — which is how accepting an outstanding invitation
 * is checked.
 */
export async function checkPlanLimit(
	organisationId: string,
	resource: LimitedResource,
	adding = 1
): Promise<LimitDenial | null> {
	if (!isCloudEdition()) return null;
	const { checkCloudPlanLimit } = await import("@/lib/base316/limits");
	return checkCloudPlanLimit(organisationId, resource, adding);
}

/** As checkPlanLimit, throwing PlanLimitError with the user-facing message. */
export async function assertPlanLimit(organisationId: string, resource: LimitedResource, adding = 1): Promise<void> {
	const denial = await checkPlanLimit(organisationId, resource, adding);
	if (!denial) return;
	throw new PlanLimitError(denial, await planLimitMessage(denial));
}

/** The user-facing sentence for a denial. */
export async function planLimitMessage(denial: LimitDenial): Promise<string> {
	const { default: getMessage } = await import("@/constants/messages");
	const m = getMessage();
	const { resource } = denial;
	// SHIELD: security-first pricing — the covered types added 2026-11-20 say what was reached and what to do.
	if (resource === "hosts" || resource === "mailboxes" || resource === "aiAgents") return m.SECURITY_FREE_CAP_REACHED(resource, denial.allowed);
	return m.PLAN_LIMIT_REACHED(resource, denial.allowed);
}

/** The response a route sends for a PlanLimitError: 402, with what to upgrade for. */
export function planLimitResponse(error: PlanLimitError): Response {
	return Response.json(
		{
			err: error.message,
			error: error.message,
			upgrade: true,
			limit: error.denial.resource,
			allowed: error.denial.allowed,
		},
		{ status: 402 }
	);
}

/**
 * The limit a new collector device of `kind` counts against: a host agent is a
 * server (hosts); Edge and proxies are not computers and are never capped
 * (Free runs Edge Community); everything else is a computer (devices).
 */
export function resourceForDeviceKind(kind: string | null | undefined): LimitedResource | null {
	if (kind === "host") return "hosts";
	if (kind === "edge" || kind === "proxy") return null;
	return "devices";
}

/** The plan limit for the organisation a database config belongs to. */
export async function checkResourceLimitForConfig(databaseConfigId: string, resource: LimitedResource | null): Promise<LimitDenial | null> {
	if (!isCloudEdition() || !resource) return null;
	const { default: prisma } = await import("@/lib/prisma");
	const config = await prisma.databaseConfig.findUnique({
		where: { id: databaseConfigId },
		select: { project: { select: { organisationId: true } } },
	});
	const organisationId = config?.project?.organisationId;
	return organisationId ? checkPlanLimit(organisationId, resource) : null;
}

/** The device limit for the organisation a database config belongs to. SHIELD: security-first pricing — by the device's kind. */
export async function checkDeviceLimitForConfig(databaseConfigId: string, kind?: string | null): Promise<LimitDenial | null> {
	return checkResourceLimitForConfig(databaseConfigId, resourceForDeviceKind(kind));
}
