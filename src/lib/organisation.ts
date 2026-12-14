import prisma from "./prisma";
import { refusesPlatformConfigLink } from "@/lib/tenancy/platform-config";
import { getCurrentUser } from "./session";
import getMessage from "@/constants/messages";
import { throwIfError } from "@/utils/error";
// SHIELD: removal records how many API keys it revoked.
import { writeAuditEvent } from "@/lib/audit/record";
// SHIELD: demo — the shared demo user is never added anywhere else (lib/demo/membership.ts).
import { refusesDemoSwitch, refusesDemoUserTarget } from "@/lib/demo/membership";
import {
	OrganisationAccessAction,
	canManageOrganisation,
} from "@/features/organisation-access";
// SHIELD: auditor access — an Auditor's membership is made and kept apart (src/lib/auditor).
import { AUDITOR_ROLE_KEY, PROVIDER_ROLE_KEY } from "@/lib/rbac/catalog";

/**
 * Generate a URL-safe slug from a name
 */
function generateOrganisationSlug(name: string): string {
	const baseSlug = name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "");

	// Add a random suffix for uniqueness
	const randomSuffix = Math.random().toString(36).substring(2, 8);
	return `${baseSlug}-${randomSuffix}`;
}

/**
 * Generate a unique organisation slug with retry logic
 */
async function generateUniqueOrganisationSlug(
	name: string,
	maxRetries: number = 10
): Promise<string> {
	for (let attempt = 0; attempt < maxRetries; attempt++) {
		const slug = generateOrganisationSlug(name);

		// Check if slug already exists
		const existing = await prisma.organisation.findUnique({
			where: { slug },
			select: { id: true },
		});

		if (!existing) {
			return slug;
		}
	}

	// If we've exhausted all retries, throw a meaningful error
	throw new Error(
		"Unable to generate a unique organization slug. Please try again or use a different name."
	);
}

/**
 * Check if a user has admin or owner role in an organisation
 */
async function hasAdminOrOwnerRole(
	organisationId: string,
	userId: string,
	action: OrganisationAccessAction
): Promise<boolean> {
	const extensionDecision = await canManageOrganisation({
		organisationId,
		userId,
		action,
	});
	if (typeof extensionDecision === "boolean") return extensionDecision;

	const membership = await prisma.organisationUser.findUnique({
		where: {
			organisationId_userId: {
				organisationId,
				userId,
			},
		},
		select: { role: true },
	});

	if (!membership) return false;

	// Owner or admin have elevated permissions
	return membership.role === "owner" || membership.role === "admin";
}

/**
 * Get a user's role in an organisation
 */
async function getUserRoleInOrganisation(
	organisationId: string,
	userId: string
): Promise<string | null> {
	const membership = await prisma.organisationUser.findUnique({
		where: {
			organisationId_userId: {
				organisationId,
				userId,
			},
		},
		select: { role: true },
	});

	return membership?.role || null;
}

async function getMembershipCurrentProjectId(
	organisationId: string,
	userId: string
) {
	const rows = await prisma.$queryRaw<{ current_project_id: string | null }[]>`
		SELECT current_project_id
		FROM organisation_users
		WHERE organisation_id = ${organisationId}
		  AND user_id = ${userId}
		LIMIT 1
	`;

	return rows[0]?.current_project_id || null;
}

async function setMembershipCurrentProjectId(
	organisationId: string,
	userId: string,
	projectId: string
) {
	await prisma.$executeRaw`
		UPDATE organisation_users
		SET current_project_id = ${projectId}
		WHERE organisation_id = ${organisationId}
		  AND user_id = ${userId}
	`;
}

async function assignUserToAllOrganisationProjects(
	organisationId: string,
	userId: string
) {
	const membership = await prisma.organisationUser.findUnique({
		where: {
			organisationId_userId: {
				organisationId,
				userId,
			},
		},
		select: { id: true, role: true },
	});
	if (!membership) return;
	// SHIELD: auditor access — an Auditor is in one project only.
	if (membership.role === AUDITOR_ROLE_KEY) return;

	const projects = await prisma.project.findMany({
		where: { organisationId },
		select: { id: true },
		orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
	});

	for (const project of projects) {
		await prisma.projectUser.upsert({
			where: {
				projectId_organisationUserId: {
					projectId: project.id,
					organisationUserId: membership.id,
				},
			},
			create: {
				projectId: project.id,
				organisationUserId: membership.id,
				userId,
			},
			update: {},
		});
	}

	if (projects[0]?.id) {
		const currentProjectId = await getMembershipCurrentProjectId(
			organisationId,
			userId
		);
		if (!currentProjectId) {
			await setMembershipCurrentProjectId(organisationId, userId, projects[0].id);
		}
	}
}

async function assignAllOrganisationMembersToProject(
	organisationId: string,
	projectId: string
) {
	const memberships = await prisma.organisationUser.findMany({
		// SHIELD: auditor access — an Auditor is never added to another project.
		where: { organisationId, role: { not: AUDITOR_ROLE_KEY } },
		select: { id: true, userId: true },
	});

	for (const membership of memberships) {
		await prisma.projectUser.upsert({
			where: {
				projectId_organisationUserId: {
					projectId,
					organisationUserId: membership.id,
				},
			},
			create: {
				projectId,
				organisationUserId: membership.id,
				userId: membership.userId,
			},
			update: {},
		});
	}
}

export async function getDefaultProjectForOrganisation(organisationId: string) {
	const existingProject = await prisma.project.findFirst({
		where: { organisationId, isDefault: true },
		orderBy: { createdAt: "asc" },
	});

	if (existingProject) return existingProject;

	return prisma.project.create({
		data: {
			organisationId,
			name: "Default Project",
			slug: "default",
			isDefault: true,
		},
	});
}

export async function getCurrentProjectForOrganisation(organisationId: string) {
	const user = await getCurrentUser();
	throwIfError(!user, getMessage().UNAUTHORIZED_USER);

	const membership = await prisma.organisationUser.findUnique({
		where: {
			organisationId_userId: {
				organisationId,
				userId: user!.id,
			},
		},
		select: { id: true },
	});

	throwIfError(!membership, getMessage().NOT_ORGANISATION_MEMBER);

	const currentProjectId = await getMembershipCurrentProjectId(
		organisationId,
		user!.id
	);

	if (currentProjectId) {
		const currentProject = await prisma.project.findFirst({
			where: {
				id: currentProjectId,
				organisationId,
			},
		});

		if (currentProject) return currentProject;
	}

	const defaultProject = await getDefaultProjectForOrganisation(organisationId);
	await setMembershipCurrentProjectId(organisationId, user!.id, defaultProject.id);

	return defaultProject;
}

export async function setCurrentProject(
	organisationId: string,
	projectId: string
) {
	const user = await getCurrentUser();
	throwIfError(!user, getMessage().UNAUTHORIZED_USER);
	// SHIELD: demo — the demo user stays in the demo organisation.
	throwIfError(
		refusesDemoSwitch(user!.id, organisationId, "organisation.project.switch"),
		getMessage().NOT_ORGANISATION_MEMBER
	);

	const membership = await prisma.organisationUser.findUnique({
		where: {
			organisationId_userId: {
				organisationId,
				userId: user!.id,
			},
		},
	});

	throwIfError(!membership, getMessage().NOT_ORGANISATION_MEMBER);

	const project = await prisma.project.findUnique({
		where: { id: projectId },
	});

	throwIfError(
		!project || project!.organisationId !== organisationId,
		getMessage().PROJECT_NOT_FOUND
	);

	await setMembershipCurrentProjectId(organisationId, user!.id, project!.id);

	return { success: true };
}

function slugify(name: string): string {
	return name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "");
}

export async function createOrganisationProject(
	organisationId: string,
	name: string
) {
	const user = await getCurrentUser();
	throwIfError(!user, getMessage().UNAUTHORIZED_USER);

	const trimmedName = name.trim();
	throwIfError(
		trimmedName.length < 1 || trimmedName.length > 120,
		getMessage().PROJECT_NAME_LENGTH_RANGE_ERROR
	);

	const isAdmin = await hasAdminOrOwnerRole(
		organisationId,
		user!.id,
		"organisation.update"
	);
	throwIfError(!isAdmin, getMessage().ONLY_ADMIN_CAN_UPDATE_ORGANISATION);

	// SHIELD: plans — the hosted plan's project limit (no-op elsewhere).
	const { assertPlanLimit } = await import("@/lib/billing/limits");
	await assertPlanLimit(organisationId, "projects");

	const baseSlug = slugify(trimmedName) || "project";
	for (let attempt = 0; attempt < 10; attempt++) {
		const suffix = Math.random().toString(36).substring(2, 8);
		const slug = `${baseSlug}-${suffix}`;
		const existing = await prisma.project.findUnique({
			where: {
				organisationId_slug: {
					organisationId,
					slug,
				},
			},
			select: { id: true },
		});

		if (!existing) {
			const project = await prisma.project.create({
				data: {
					organisationId,
					name: trimmedName,
					slug,
				},
			});
			await assignAllOrganisationMembersToProject(organisationId, project.id);

			// A project is where telemetry lands, so in the cloud edition it
			// gets its own database here rather than a form later.
			// SHIELD: plans — a free organisation's is made on first need instead.
			const currentUser = await getCurrentUser();
			const { provisionsAtCreation } = await import("@/lib/tenancy/provision-policy");
			if (currentUser?.id && (await provisionsAtCreation(organisationId))) {
				const { tryProvisionTenantDatabase } = await import(
					"@/lib/tenancy/provision"
				);
				await tryProvisionTenantDatabase({
					projectId: project.id,
					userId: currentUser.id,
				});
			}

			return project;
		}
	}

	throw new Error("Unable to generate a unique project slug.");
}

/**
 * Create a new organisation
 */
export async function createOrganisation(name: string) {
	const user = await getCurrentUser();
	throwIfError(!user, getMessage().UNAUTHORIZED_USER);
	// SHIELD: demo — the demo user owns nothing but the demo organisation.
	throwIfError(
		refusesDemoUserTarget(user!.id, "organisation.create"),
		getMessage().DEMO_READ_ONLY_REFUSED
	);

	const slug = await generateUniqueOrganisationSlug(name);

	const organisation = await prisma.organisation.create({
		data: {
			name,
			slug,
			createdByUserId: user!.id,
			projects: {
				create: {
					name: "Default Project",
					slug: "default",
					isDefault: true,
				},
			},
		},
		include: {
			projects: true,
		},
	});

	// Whether to switch them to it. Somebody who already owns the organisation
	// they are in is making a second one and should not be moved off the
	// first. Somebody who owns none — a new sign-up, or a person who was only
	// ever a member of somewhere else — created this one to work in it, and
	// leaving them where they were meant a customer stayed parked in the
	// platform's own organisation after creating theirs.
	const currentMembership = await prisma.organisationUser.findFirst({
		where: { userId: user!.id, isCurrent: true },
		select: { role: true },
	});
	const makeCurrent = !currentMembership || currentMembership.role !== "owner";
	if (makeCurrent) {
		await prisma.organisationUser.updateMany({
			where: { userId: user!.id, isCurrent: true },
			data: { isCurrent: false },
		});
	}

	// Add creator as a member with owner role
	const creatorMembership = await prisma.organisationUser.create({
		data: {
			organisationId: organisation.id,
			userId: user!.id,
			role: "owner",
			isCurrent: makeCurrent,
		},
	});
	if (organisation.projects?.[0]?.id) {
		await prisma.projectUser.create({
			data: {
				projectId: organisation.projects[0].id,
				organisationUserId: creatorMembership.id,
				userId: user!.id,
			},
		});
		await setMembershipCurrentProjectId(
			organisation.id,
			user!.id,
			organisation.projects[0].id
		);
	}

	// Migrate orphaned configs and shared users to the new org
	await migrateUserConfigsToOrganisation(organisation.id, user!.id);

	// The billing account for this organisation. Its externalId is the
	// organisation id, which is what the entitlement check asks by — so this
	// failing means every feature check falls back to "could not answer", not
	// that the organisation is broken. Never throws.
	// SHIELD: plans — and its plan record, Personal until Base316 says otherwise.
	const { setUpHostedOrganisation } = await import("@/lib/base316/organisation-setup");
	await setUpHostedOrganisation({ id: organisation.id, name: organisation.name, email: user!.email });

	// In the cloud edition the tenant's ClickHouse database is made here, so
	// nobody is shown a connection form. Deliberately after the migration
	// above: somebody who already had a config keeps it rather than being
	// handed a second, empty database.
	// SHIELD: plans — a free (Personal) organisation's is made on first need
	// instead (lib/tenancy/provision-policy.ts).
	const { provisionsAtCreation } = await import("@/lib/tenancy/provision-policy");
	if (organisation.projects?.[0]?.id && (await provisionsAtCreation(organisation.id))) {
		const { tryProvisionTenantDatabase } = await import("@/lib/tenancy/provision");
		await tryProvisionTenantDatabase({
			projectId: organisation.projects[0].id,
			userId: user!.id,
		});
	}

	return organisation;
}

/**
 * Get all organisations for the current user
 */
export async function getOrganisationsByUser() {
	const user = await getCurrentUser();
	throwIfError(!user, getMessage().UNAUTHORIZED_USER);

	const orgUsers = await prisma.organisationUser.findMany({
		where: {
			userId: user!.id,
		},
		include: {
			organisation: {
				include: {
					_count: {
						select: { members: true },
					},
				},
			},
		},
		orderBy: {
			organisation: {
				createdAt: "asc",
			},
		},
	});

	return orgUsers.map((orgUser) => ({
		id: orgUser.organisation.id,
		name: orgUser.organisation.name,
		slug: orgUser.organisation.slug,
		isCurrent: orgUser.isCurrent,
		memberCount: orgUser.organisation._count.members,
		createdByUserId: orgUser.organisation.createdByUserId,
	}));
}

/**
 * Get the current active organisation for a user
 */
export async function getCurrentOrganisation() {
	const user = await getCurrentUser();
	throwIfError(!user, getMessage().UNAUTHORIZED_USER);

	const orgUser = await prisma.organisationUser.findFirst({
		where: {
			userId: user!.id,
			isCurrent: true,
		},
		include: {
			organisation: {
				include: {
					_count: {
						select: { members: true },
					},
				},
			},
		},
	});

	if (!orgUser) {
		return null;
	}

	return {
		id: orgUser.organisation.id,
		name: orgUser.organisation.name,
		slug: orgUser.organisation.slug,
		isCurrent: true,
		memberCount: orgUser.organisation._count.members,
		createdByUserId: orgUser.organisation.createdByUserId,
	};
}

/**
 * Set the current organisation for a user
 */
export async function setCurrentOrganisation(organisationId: string) {
	const user = await getCurrentUser();
	throwIfError(!user, getMessage().UNAUTHORIZED_USER);
	// SHIELD: demo — the demo user stays in the demo organisation, whatever
	// memberships the data says it has.
	throwIfError(
		refusesDemoSwitch(user!.id, organisationId, "organisation.switch"),
		getMessage().NOT_ORGANISATION_MEMBER
	);

	// Verify user is a member of the organisation
	const membership = await prisma.organisationUser.findUnique({
		where: {
			organisationId_userId: {
				organisationId,
				userId: user!.id,
			},
		},
	});

	throwIfError(!membership, getMessage().NOT_ORGANISATION_MEMBER);

	// Atomically unset all current orgs and set the new one in a transaction
	// This prevents a race condition where concurrent requests could see
	// no current organisation between the two operations
	const defaultProject = await getDefaultProjectForOrganisation(organisationId);
	const currentProjectId =
		(await getMembershipCurrentProjectId(organisationId, user!.id)) ||
		defaultProject.id;

	await prisma.$transaction([
		// Unset all current orgs for this user
		prisma.organisationUser.updateMany({
			where: {
				userId: user!.id,
				isCurrent: true,
			},
			data: {
				isCurrent: false,
			},
		}),
		// Set the new current org
		prisma.organisationUser.update({
			where: {
				organisationId_userId: {
					organisationId,
					userId: user!.id,
				},
			},
			data: {
				isCurrent: true,
			},
		}),
	]);
	await setMembershipCurrentProjectId(organisationId, user!.id, currentProjectId);

	return { success: true };
}

/**
 * Update organisation details
 */
export async function updateOrganisation(
	id: string,
	data: { name?: string }
) {
	const user = await getCurrentUser();
	throwIfError(!user, getMessage().UNAUTHORIZED_USER);

	// Verify user has admin or owner role
	const hasPermission = await hasAdminOrOwnerRole(
		id,
		user!.id,
		"organisation.update"
	);
	throwIfError(!hasPermission, getMessage().ONLY_ADMIN_CAN_UPDATE_ORGANISATION);

	const updateData: { name?: string } = {};
	if (data.name) {
		updateData.name = data.name;
	}

	if (Object.keys(updateData).length === 0) {
		throw new Error(getMessage().ORGANISATION_NOTHING_TO_UPDATE);
	}

	return await prisma.organisation.update({
		where: { id },
		data: updateData,
	});
}

/**
 * Delete an organisation (only if creator and sole member)
 */
export async function deleteOrganisation(id: string) {
	const user = await getCurrentUser();
	throwIfError(!user, getMessage().UNAUTHORIZED_USER);

	const organisation = await prisma.organisation.findUnique({
		where: { id },
		include: {
			_count: {
				select: { members: true },
			},
		},
	});

	throwIfError(!organisation, getMessage().ORGANISATION_NOT_FOUND);
	throwIfError(
		organisation!.createdByUserId !== user!.id,
		getMessage().ORGANISATION_ONLY_CREATOR_CAN_DELETE
	);
	throwIfError(
		organisation!._count.members > 1,
		getMessage().ORGANISATION_CANNOT_DELETE_WITH_MEMBERS
	);

	// Check if this is the user's current organisation before deletion
	const membership = await prisma.organisationUser.findUnique({
		where: {
			organisationId_userId: {
				organisationId: id,
				userId: user!.id,
			},
		},
	});

	const wasCurrentOrg = membership?.isCurrent;

	// SHIELD: deleting goes through closure, so the organisation's ClickHouse
	// databases go with it, a legal hold stops it, and a tombstone records it.
	// Self-hosted, the deletion runs now; in the cloud, the data is deleted
	// after the 30 days every closure gets, and the owner can still cancel.
	const { closeOrganisation } = await import("@/lib/offboarding/lifecycle");
	const { isCloudEdition } = await import("@/lib/edition");
	const immediate = !isCloudEdition();
	await closeOrganisation({ organisationId: id, reason: "owner_closed", actorUserId: user!.id, immediate });
	if (!immediate) return { success: true, scheduled: true };
	const { deleteOrganisationData } = await import("@/lib/offboarding/deletion");
	const outcome = await deleteOrganisationData(id);
	if (outcome.status !== "deleted") return { success: true, scheduled: true, deletion: outcome.status };

	// If this was the user's current org, set another org as current
	if (wasCurrentOrg) {
		const remainingOrgs = await prisma.organisationUser.findFirst({
			where: {
				userId: user!.id,
			},
			orderBy: {
				createdAt: "asc", // Set the oldest org as current
			},
		});

		if (remainingOrgs) {
			await prisma.organisationUser.update({
				where: {
					id: remainingOrgs.id,
				},
				data: {
					isCurrent: true,
				},
			});
		}
	}

	return { success: true };
}

/**
 * Invite a user to an organisation
 */
export async function inviteUserToOrganisation(
	organisationId: string,
	email: string,
	// SHIELD: invitations with a role — the role they join with; omitted or null is the default.
	options: { roleId?: unknown } = {}
) {
	const user = await getCurrentUser();
	throwIfError(!user, getMessage().UNAUTHORIZED_USER);

	// Verify inviter has admin or owner role
	const hasPermission = await hasAdminOrOwnerRole(
		organisationId,
		user!.id,
		"members.invite"
	);
	throwIfError(!hasPermission, getMessage().ONLY_ADMIN_CAN_INVITE);

	// SHIELD: invitations with a role — checked before anything is written.
	const { invitationRoleFor, joiningRoleFields } = await import("@/lib/rbac/roles");
	const invitedRoleId = await invitationRoleFor(organisationId, options.roleId, user!.id);

	// Validate and normalize email
	const normalizedEmail = email.toLowerCase().trim();
	
	// Validate email is not empty
	if (!normalizedEmail) {
		throw new Error(getMessage().EMAIL_REQUIRED);
	}
	
	// Validate email format - using a safer regex pattern that avoids ReDoS
	// This pattern is more restrictive but safe from catastrophic backtracking
	const EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
	if (!EMAIL_REGEX.test(normalizedEmail)) {
		throw new Error(getMessage().INVALID_EMAIL_FORMAT);
	}

	// Check if user already exists
	const existingUser = await prisma.user.findUnique({
		where: { email: normalizedEmail },
	});

	if (existingUser) {
		// SHIELD: demo — the shared demo user's email is public; it is never
		// added to another organisation.
		throwIfError(
			refusesDemoUserTarget(existingUser.id, "organisation.invite"),
			getMessage().USER_CANNOT_BE_INVITED
		);

		// Check if already a member
		const existingMembership = await prisma.organisationUser.findUnique({
			where: {
				organisationId_userId: {
					organisationId,
					userId: existingUser.id,
				},
			},
		});

		if (existingMembership) {
			throw new Error(getMessage().USER_ALREADY_ORGANISATION_MEMBER);
		}

		// SHIELD: plans — a new member takes a seat on the hosted plan (no-op elsewhere).
		const { assertPlanLimit } = await import("@/lib/billing/limits");
		await assertPlanLimit(organisationId, "seats");

		// Add them directly, with the role they were invited with (else the default).
		await prisma.organisationUser.create({
			data: {
				organisationId,
				userId: existingUser.id,
				...(await joiningRoleFields(organisationId, invitedRoleId)),
				isCurrent: false,
			},
		});

		await assignUserToAllOrganisationProjects(organisationId, existingUser.id);

		// Share all organisation database configs with the new member
		await shareOrganisationDatabaseConfigs(organisationId, existingUser.id);

		return { added: true, invited: false };
	}

	// Check if already invited
	const existingInvite = await prisma.organisationInvitedUser.findUnique({
		where: {
			organisationId_email: {
				organisationId,
				email: normalizedEmail,
			},
		},
	});

	if (existingInvite) {
		throw new Error(getMessage().USER_ALREADY_INVITED);
	}

	// SHIELD: plans — an invitation holds a seat on the hosted plan (no-op elsewhere).
	const { assertPlanLimit } = await import("@/lib/billing/limits");
	await assertPlanLimit(organisationId, "seats");

	// Create invitation
	await prisma.organisationInvitedUser.create({
		data: {
			organisationId,
			email: normalizedEmail,
			invitedByUserId: user!.id,
			roleId: invitedRoleId,
		},
	});

	// SHIELD: plans — email the invitation when invitation emails are on
	// (SHIELD360_INVITATION_EMAILS and an email transport). Best effort; the
	// invitation stands either way and converts on first sign-in.
	const { invitationEmailsEnabled, sendInvitationEmail, appUrl } = await import("@/lib/mail/invitations");
	if (invitationEmailsEnabled()) {
		const organisation = await prisma.organisation.findUnique({ where: { id: organisationId }, select: { name: true } });
		await sendInvitationEmail({
			to: normalizedEmail,
			organisationName: organisation?.name || "",
			inviterName: user!.name,
			link: `${appUrl()}/login`,
		});
	}

	return { added: false, invited: true };
}

/**
 * Get pending invitations for a user
 */
export async function getPendingInvitationsForUser() {
	const user = await getCurrentUser();
	throwIfError(!user, getMessage().UNAUTHORIZED_USER);

	// Normalize email to lowercase for case-insensitive comparison
	const normalizedEmail = user!.email.toLowerCase().trim();

	const invitations = await prisma.organisationInvitedUser.findMany({
		where: {
			email: normalizedEmail,
		},
		include: {
			organisation: true,
		},
	});

	return invitations.map((invite) => ({
		id: invite.id,
		organisationId: invite.organisationId,
		organisationName: invite.organisation.name,
		invitedByUserId: invite.invitedByUserId,
		createdAt: invite.createdAt,
	}));
}

/**
 * Accept an invitation
 */
export async function acceptInvitation(invitationId: string) {
	const user = await getCurrentUser();
	throwIfError(!user, getMessage().UNAUTHORIZED_USER);

	const invitation = await prisma.organisationInvitedUser.findUnique({
		where: { id: invitationId },
	});

	throwIfError(!invitation, getMessage().INVITATION_NOT_FOUND);
	
	// Normalize both emails to lowercase for case-insensitive comparison
	const normalizedInvitationEmail = invitation!.email.toLowerCase().trim();
	const normalizedUserEmail = user!.email.toLowerCase().trim();
	
	throwIfError(
		normalizedInvitationEmail !== normalizedUserEmail,
		getMessage().INVITATION_NOT_FOR_YOU
	);
	// SHIELD: demo — the shared demo user cannot join another organisation.
	throwIfError(
		refusesDemoUserTarget(user!.id, "organisation.invitation.accept"),
		getMessage().USER_CANNOT_BE_INVITED
	);
	// SHIELD: managed services — a provider's invitation makes them staff
	// under its grant, or nothing once the grant has ended. Before the seat
	// check: a provider's staff hold no seat.
	if (invitation!.role === PROVIDER_ROLE_KEY) {
		const { acceptProviderInvitation } = await import("@/lib/managed/grants");
		const outcome = await acceptProviderInvitation(invitation!, user!.id);
		await prisma.organisationInvitedUser.delete({ where: { id: invitationId } });
		throwIfError(outcome === "already_member", getMessage().USER_ALREADY_ORGANISATION_MEMBER);
		throwIfError(outcome !== "added", getMessage().MANAGED_INVITATION_ENDED);
		return { success: true };
	}
	// SHIELD: plans — the invitation already holds a seat; refused only when
	// the organisation is over its seats (after a downgrade). No-op elsewhere.
	const { assertPlanLimit } = await import("@/lib/billing/limits");
	await assertPlanLimit(invitation!.organisationId, "seats", 0);

	// SHIELD: auditor access — an Auditor's invitation makes an Auditor of its
	// one environment, or nothing once its access has ended.
	if (invitation!.role === AUDITOR_ROLE_KEY) {
		const { acceptAuditorInvitation } = await import("@/lib/auditor/invite");
		const outcome = await acceptAuditorInvitation(invitation!, user!.id);
		await prisma.organisationInvitedUser.delete({ where: { id: invitationId } });
		// An existing member keeps their membership; the stale invitation goes.
		throwIfError(outcome === "already_member", getMessage().USER_ALREADY_ORGANISATION_MEMBER);
		throwIfError(outcome !== "added", getMessage().AUDITOR_INVITATION_ENDED);
		return { success: true };
	}

	// Create membership, with the role the invitation carried (else the default).
	const { joiningRoleFields } = await import("@/lib/rbac/roles");
	await prisma.organisationUser.create({
		data: {
			organisationId: invitation!.organisationId,
			userId: user!.id,
			...(await joiningRoleFields(invitation!.organisationId, invitation!.roleId)),
			isCurrent: false,
		},
	});

	await assignUserToAllOrganisationProjects(invitation!.organisationId, user!.id);

	// Share all organisation database configs with the new member
	await shareOrganisationDatabaseConfigs(invitation!.organisationId, user!.id);

	// Delete invitation
	await prisma.organisationInvitedUser.delete({
		where: { id: invitationId },
	});

	return { success: true };
}

/**
 * Decline an invitation
 */
export async function declineInvitation(invitationId: string) {
	const user = await getCurrentUser();
	throwIfError(!user, getMessage().UNAUTHORIZED_USER);

	const invitation = await prisma.organisationInvitedUser.findUnique({
		where: { id: invitationId },
	});

	throwIfError(!invitation, getMessage().INVITATION_NOT_FOUND);
	
	// Normalize both emails to lowercase for case-insensitive comparison
	const normalizedInvitationEmail = invitation!.email.toLowerCase().trim();
	const normalizedUserEmail = user!.email.toLowerCase().trim();
	
	throwIfError(
		normalizedInvitationEmail !== normalizedUserEmail,
		getMessage().INVITATION_NOT_FOR_YOU
	);

	await prisma.organisationInvitedUser.delete({
		where: { id: invitationId },
	});

	return { success: true };
}

/**
 * Move pending invitations to membership when a user is created
 */
export async function moveInvitationsToMembership(
	email: string,
	userId: string
) {
	// SHIELD: demo — pending invitations never turn into memberships for the demo user.
	if (refusesDemoUserTarget(userId, "organisation.invitation.move")) return;

	// Normalize email to lowercase for case-insensitive comparison
	const normalizedEmail = email.toLowerCase().trim();
	
	const invitations = await prisma.organisationInvitedUser.findMany({
		where: { email: normalizedEmail },
	});

	const { joiningRoleFields } = await import("@/lib/rbac/roles");
	const { checkPlanLimit } = await import("@/lib/billing/limits");
	for (const invitation of invitations) {
		// SHIELD: auditor access — an Auditor's invitation makes an Auditor of
		// its one environment, or nothing once its access has ended.
		if (invitation.role === AUDITOR_ROLE_KEY) {
			const { acceptAuditorInvitation } = await import("@/lib/auditor/invite");
			await acceptAuditorInvitation(invitation, userId);
			await prisma.organisationInvitedUser.delete({ where: { id: invitation.id } });
			continue;
		}
		// SHIELD: managed services — likewise a provider's, under its grant.
		if (invitation.role === PROVIDER_ROLE_KEY) {
			const { acceptProviderInvitation } = await import("@/lib/managed/grants");
			await acceptProviderInvitation(invitation, userId);
			await prisma.organisationInvitedUser.delete({ where: { id: invitation.id } });
			continue;
		}
		// SHIELD: plans — an organisation over its seats keeps the invitation
		// outstanding rather than adding the member (no-op elsewhere).
		if (await checkPlanLimit(invitation.organisationId, "seats", 0)) continue;

		// Create membership, with the role the invitation carried (else the default).
		await prisma.organisationUser.create({
			data: {
				organisationId: invitation.organisationId,
				userId,
				...(await joiningRoleFields(invitation.organisationId, invitation.roleId)),
				isCurrent: false,
			},
		});

		// Share all organisation database configs with the new member
		await shareOrganisationDatabaseConfigs(invitation.organisationId, userId);

		// Delete invitation
		await prisma.organisationInvitedUser.delete({
			where: { id: invitation.id },
		});
	}
}

/**
 * Remove a user from an organisation
 */
export async function removeUserFromOrganisation(
	organisationId: string,
	userId: string
) {
	const user = await getCurrentUser();
	throwIfError(!user, getMessage().UNAUTHORIZED_USER);

	const organisation = await prisma.organisation.findUnique({
		where: { id: organisationId },
	});

	throwIfError(!organisation, getMessage().ORGANISATION_NOT_FOUND);

	// Check if user removing themselves
	const isSelfRemoval = userId === user!.id;

	if (isSelfRemoval) {
		// Creator cannot remove themselves at all
		if (userId === organisation!.createdByUserId) {
			const memberCount = await prisma.organisationUser.count({
				where: { organisationId },
			});
			if (memberCount > 1) {
				throw new Error(getMessage().CANNOT_LEAVE_WITH_MEMBERS);
			} else {
				// memberCount === 1, they are the sole member
				throw new Error(getMessage().CREATOR_CANNOT_LEAVE_ALONE);
			}
		}
		// Regular members and admins can remove themselves
	} else {
		// Removing someone else - need admin or owner permissions
		const currentUserRole = await getUserRoleInOrganisation(
			organisationId,
			user!.id
		);
		throwIfError(
			!currentUserRole,
			getMessage().NOT_ORGANISATION_MEMBER
		);

		const targetUserRole = await getUserRoleInOrganisation(
			organisationId,
			userId
		);

		// Only admins and owners can remove other members by default. Enterprise can
		// override this through the organisation access extension hook.
		const extensionDecision = await canManageOrganisation({
			organisationId,
			userId: user!.id,
			action: "members.remove",
		});
		const hasPermission =
			typeof extensionDecision === "boolean"
				? extensionDecision
				: currentUserRole === "owner" || currentUserRole === "admin";
		throwIfError(
			!hasPermission,
			getMessage().ONLY_ADMIN_CAN_REMOVE_MEMBERS
		);

		// Only owner can remove admins or other owners
		if (
			(targetUserRole === "admin" || targetUserRole === "owner") &&
			currentUserRole !== "owner"
		) {
			throw new Error(getMessage().CANNOT_REMOVE_ADMIN_OR_OWNER);
		}

		// Owner cannot be removed
		if (userId === organisation!.createdByUserId) {
			throw new Error(getMessage().CANNOT_REMOVE_ADMIN_OR_OWNER);
		}
	}

	// Check if this is the user's current organisation
	const membership = await prisma.organisationUser.findUnique({
		where: {
			organisationId_userId: {
				organisationId,
				userId,
			},
		},
	});

	const wasCurrentOrg = membership?.isCurrent;

	// SHIELD: config links, the user's API keys for this organisation and the
	// membership go together, so a removed member never keeps a working key.
	const revokedApiKeys = await prisma.$transaction(async (tx) => {
		// Remove user from all database configs in this organisation
		await tx.databaseConfigUser.deleteMany({
			where: {
				userId,
				databaseConfig: {
					project: {
						organisationId,
					},
				},
			},
		});

		const revoked = await revokeMemberAPIKeys(tx, organisationId, userId, user!.id);

		// Remove user from organisation
		await tx.organisationUser.delete({
			where: {
				organisationId_userId: {
					organisationId,
					userId,
				},
			},
		});

		// If this was the user's current org, set another org as current
		if (wasCurrentOrg) {
			const remainingOrgs = await tx.organisationUser.findFirst({
				where: {
					userId,
				},
				orderBy: {
					createdAt: "asc", // Set the oldest org as current
				},
			});

			if (remainingOrgs) {
				await tx.organisationUser.update({
					where: {
						id: remainingOrgs.id,
					},
					data: {
						isCurrent: true,
					},
				});
			}
		}

		return revoked;
	});

	// SHIELD: invitations with a role — and out of the Base316 team, so the
	// onboarding self-sync cannot add them back (hosted only; best effort).
	{
		const removed = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
		if (removed?.email) {
			const { removeFromBase316Tenant } = await import("@/lib/base316/membership");
			await removeFromBase316Tenant(organisationId, removed.email);
		}
	}

	// SHIELD: the count only; no key material is recorded.
	await writeAuditEvent(
		{
			category: "change",
			action: "organisation.member.api_keys.revoke",
			outcome: "success",
			targetType: "user",
			targetId: userId,
			metadata: { revokedApiKeys, selfRemoval: isSelfRemoval },
		},
		{
			actorType: "user",
			actorId: user!.id,
			actorEmail: user!.email ?? undefined,
			organisationId,
		}
	);
	// SHIELD: agent identity coverage — agents the member owned here are now orphaned.
	await notifyAgentOwnerLeft(organisationId, userId);

	return { success: true };
}

/**
 * SHIELD: soft-delete (as deleteAPIKey does) every live API key the user
 * created for a database config of this organisation. Returns how many.
 * Runs inside the caller's transaction. SHIELD: exported for SCIM deprovisioning.
 */
export async function revokeMemberAPIKeys(
	tx: Pick<typeof prisma, "aPIKeys">,
	organisationId: string,
	userId: string,
	revokedByUserId: string | null
): Promise<number> {
	const result = await tx.aPIKeys.updateMany({
		where: {
			createdByUserId: userId,
			isDeleted: false,
			databaseConfig: { project: { organisationId } },
		},
		data: {
			isDeleted: true,
			deletedAt: new Date(),
			deletedByUserId: revokedByUserId,
		},
	});
	return result.count;
}

/**
 * Get members of an organisation
 */
export async function getOrganisationMembers(organisationId: string) {
	const user = await getCurrentUser();
	throwIfError(!user, getMessage().UNAUTHORIZED_USER);

	// Verify user is a member
	const membership = await prisma.organisationUser.findUnique({
		where: {
			organisationId_userId: {
				organisationId,
				userId: user!.id,
			},
		},
	});

	throwIfError(!membership, getMessage().NOT_ORGANISATION_MEMBER);

	const members = await prisma.organisationUser.findMany({
		where: { organisationId },
		include: {
			user: {
				select: {
					id: true,
					email: true,
					name: true,
					image: true,
				},
			},
		},
		orderBy: {
			createdAt: "asc",
		},
	});

	const organisation = await prisma.organisation.findUnique({
		where: { id: organisationId },
	});

	// SHIELD: auditor access — an Auditor shows when their access ends, and as expired after.
	const { auditorAccessEnded } = await import("@/lib/auditor/policy");
	const now = new Date();
	return members.map((member) => ({
		id: member.user.id,
		email: member.user.email,
		name: member.user.name,
		image: member.user.image,
		isCreator: member.user.id === organisation!.createdByUserId,
		role: member.user.id === organisation!.createdByUserId ? "owner" : member.role,
		/** The role they have been given, when one has been. */
		roleId: member.roleId,
		joinedAt: member.createdAt,
		...(member.role === AUDITOR_ROLE_KEY
			? {
					accessExpiresAt: member.accessExpiresAt ? member.accessExpiresAt.toISOString() : null,
					accessEnded: auditorAccessEnded(member, now),
				}
			: {}),
	}));
}

/**
 * Update member role in an organisation
 */
export async function updateMemberRole(
	organisationId: string,
	userId: string,
	role: string
) {
	const user = await getCurrentUser();
	throwIfError(!user, getMessage().UNAUTHORIZED_USER);

	const organisation = await prisma.organisation.findUnique({
		where: { id: organisationId },
	});

	throwIfError(!organisation, getMessage().ORGANISATION_NOT_FOUND);

	// Validate role
	throwIfError(
		!["member", "admin"].includes(role),
		getMessage().INVALID_MEMBER_ROLE
	);

	// Cannot change owner's role
	throwIfError(
		userId === organisation!.createdByUserId,
		getMessage().CANNOT_CHANGE_OWNER_ROLE
	);

	// Get current user's role
	const currentUserRole = await getUserRoleInOrganisation(
		organisationId,
		user!.id
	);
	throwIfError(!currentUserRole, getMessage().NOT_ORGANISATION_MEMBER);

	// Get target user's current role
	const targetUserRole = await getUserRoleInOrganisation(
		organisationId,
		userId
	);
	throwIfError(!targetUserRole, getMessage().NOT_ORGANISATION_MEMBER);
	// SHIELD: auditor access — an Auditor's access is ended by removing them,
	// never by turning them into a member without an expiry.
	throwIfError(targetUserRole === AUDITOR_ROLE_KEY, getMessage().AUDITOR_ROLE_FIXED);
	// SHIELD: managed services — nor a provider's: revoke or change the grant.
	throwIfError(targetUserRole === PROVIDER_ROLE_KEY, getMessage().PROVIDER_ROLE_FIXED);

	// Only admins and owners can update roles by default. Enterprise can override
	// this through the organisation access extension hook.
	const extensionDecision = await canManageOrganisation({
		organisationId,
		userId: user!.id,
		action: "members.role_change",
	});
	const hasPermission =
		typeof extensionDecision === "boolean"
			? extensionDecision
			: currentUserRole === "owner" || currentUserRole === "admin";
	throwIfError(!hasPermission, getMessage().ONLY_ADMIN_OR_OWNER_CAN_UPDATE_ROLES);

	// Only owner can change admin roles (demote admin to member)
	// Admins can promote members to admin
	if (targetUserRole === "admin") {
		throwIfError(
			currentUserRole !== "owner",
			getMessage().CANNOT_CHANGE_ADMIN_ROLE
		);
	}

	await prisma.organisationUser.update({
		where: {
			organisationId_userId: {
				organisationId,
				userId,
			},
		},
		data: {
			role,
		},
	});

	return { success: true };
}

/**
 * Get pending invites for an organisation
 */
export async function getOrganisationPendingInvites(organisationId: string) {
	const user = await getCurrentUser();
	throwIfError(!user, getMessage().UNAUTHORIZED_USER);

	// Verify user is a member
	const membership = await prisma.organisationUser.findUnique({
		where: {
			organisationId_userId: {
				organisationId,
				userId: user!.id,
			},
		},
	});

	throwIfError(!membership, getMessage().NOT_ORGANISATION_MEMBER);

	const invites = await prisma.organisationInvitedUser.findMany({
		where: { organisationId },
		orderBy: {
			createdAt: "desc",
		},
	});

	return invites.map((invite) => ({
		id: invite.id,
		email: invite.email,
		invitedAt: invite.createdAt,
		// SHIELD: invitations with a role — the role they will join with (null: the default).
		roleId: invite.roleId,
		role: invite.role,
	}));
}

/**
 * Cancel an invitation
 */
export async function cancelInvitation(invitationId: string) {
	const user = await getCurrentUser();
	throwIfError(!user, getMessage().UNAUTHORIZED_USER);

	const invitation = await prisma.organisationInvitedUser.findUnique({
		where: { id: invitationId },
		include: { organisation: true },
	});

	throwIfError(!invitation, getMessage().INVITATION_NOT_FOUND);

	// Verify user has admin or owner role
	const hasPermission = await hasAdminOrOwnerRole(
		invitation!.organisationId,
		user!.id,
		"members.invite"
	);
	throwIfError(!hasPermission, getMessage().ONLY_ADMIN_CAN_CANCEL_INVITATION);

	await prisma.organisationInvitedUser.delete({
		where: { id: invitationId },
	});

	return { success: true };
}

/**
 * Get organisation by ID
 */
export async function getOrganisationById(id: string) {
	const user = await getCurrentUser();
	throwIfError(!user, getMessage().UNAUTHORIZED_USER);

	// Verify user is a member
	const membership = await prisma.organisationUser.findUnique({
		where: {
			organisationId_userId: {
				organisationId: id,
				userId: user!.id,
			},
		},
	});

	throwIfError(!membership, getMessage().NOT_ORGANISATION_MEMBER);

	const organisation = await prisma.organisation.findUnique({
		where: { id },
		include: {
			_count: {
				select: { members: true },
			},
		},
	});

	if (!organisation) {
		return null;
	}

	return {
		id: organisation.id,
		name: organisation.name,
		slug: organisation.slug,
		isCurrent: membership!.isCurrent,
		memberCount: organisation._count.members,
		createdByUserId: organisation.createdByUserId,
	};
}

/**
 * Migrate a user's orphaned DB configs to an organisation.
 * Also adds users who share those configs as members of the org.
 */
async function migrateUserConfigsToOrganisation(
	organisationId: string,
	userId: string
) {
	const project = await getDefaultProjectForOrganisation(organisationId);

	// Find all orphaned DB configs the user has access to
	const userConfigLinks = await prisma.databaseConfigUser.findMany({
		where: {
			userId,
			databaseConfig: {
				projectId: null,
			},
		},
		select: { databaseConfigId: true },
	});

	if (userConfigLinks.length === 0) return;

	const orphanedConfigIds = userConfigLinks.map(
		(link) => link.databaseConfigId
	);

	// Move those configs to the new organisation default project
	await prisma.databaseConfig.updateMany({
		where: { id: { in: orphanedConfigIds } },
		data: { projectId: project.id },
	});

	// Find other users who share those configs
	const sharedUserLinks = await prisma.databaseConfigUser.findMany({
		where: {
			databaseConfigId: { in: orphanedConfigIds },
			userId: { not: userId },
		},
		select: { userId: true },
		distinct: ["userId"],
	});

	for (const { userId: sharedUserId } of sharedUserLinks) {
		// SHIELD: demo — sharing a config with the demo user never makes it a member.
		if (refusesDemoUserTarget(sharedUserId, "organisation.config-migration")) continue;

		// Check if already a member
		const existingMembership = await prisma.organisationUser.findUnique({
			where: {
				organisationId_userId: {
					organisationId,
					userId: sharedUserId,
				},
			},
		});

		// Check if the user already has a current org
		const hasCurrentOrg = await prisma.organisationUser.findFirst({
			where: { userId: sharedUserId, isCurrent: true },
		});

		if (!existingMembership) {
			await prisma.organisationUser.create({
				data: {
					organisationId,
					userId: sharedUserId,
					role: "member",
					isCurrent: !hasCurrentOrg,
				},
			});
			await setMembershipCurrentProjectId(
				organisationId,
				sharedUserId,
				project.id
			);
			await assignUserToAllOrganisationProjects(organisationId, sharedUserId);
		} else if (!hasCurrentOrg) {
			// Existing membership but no current org — fix it
			await prisma.organisationUser.update({
				where: {
					organisationId_userId: {
						organisationId,
						userId: sharedUserId,
					},
				},
				data: { isCurrent: true },
			});
			await setMembershipCurrentProjectId(
				organisationId,
				sharedUserId,
				project.id
			);
			await assignUserToAllOrganisationProjects(organisationId, sharedUserId);
		} else {
			await assignUserToAllOrganisationProjects(organisationId, sharedUserId);
		}

		// Share org DB configs with the new member
		await shareOrganisationDatabaseConfigs(organisationId, sharedUserId);

		// Mark as onboarded
		await prisma.user.update({
			where: { id: sharedUserId },
			data: { hasCompletedOnboarding: true },
		});
	}
}

/**
 * Share all database configs in an organisation with a user
 */
// SHIELD: exported for SAML and SCIM, which add members too.
export async function shareOrganisationDatabaseConfigs(
	organisationId: string,
	userId: string
) {
	// SHIELD: auditor access — an Auditor is linked to their one environment only.
	const auditor = await prisma.organisationUser.findUnique({
		where: { organisationId_userId: { organisationId, userId } },
		select: { role: true },
	});
	if (auditor?.role === AUDITOR_ROLE_KEY) return;

	const project = await getDefaultProjectForOrganisation(organisationId);

	// Get all database configs for this organisation
	const databaseConfigs = await prisma.databaseConfig.findMany({
		where: { projectId: project.id },
		orderBy: {
			createdAt: "asc",
		},
	});

	if (databaseConfigs.length === 0) return;

	// Check if user has any current database config in this project
	const existingCurrentConfig = await prisma.databaseConfigUser.findFirst({
		where: {
			userId,
			isCurrent: true,
			databaseConfig: {
				projectId: project.id,
			},
		},
	});
	let hasAssignedCurrentToNewShare = false;

	// Add user to each database config with view permissions
	for (let i = 0; i < databaseConfigs.length; i++) {
		const config = databaseConfigs[i];
		if (await refusesPlatformConfigLink(config.id, userId)) continue;
		
		// Check if user already has access
		const existingAccess = await prisma.databaseConfigUser.findUnique({
			where: {
				databaseConfigId_userId: {
					databaseConfigId: config.id,
					userId,
				},
			},
		});

		// Only add if they don't already have access
		if (!existingAccess) {
			// Set the first config actually shared as current if user has no current config
			const shouldBeCurrent =
				!existingCurrentConfig && !hasAssignedCurrentToNewShare;

			await prisma.databaseConfigUser.create({
				data: {
					databaseConfigId: config.id,
					userId,
					isCurrent: shouldBeCurrent,
					canEdit: false,
					canShare: false,
					canDelete: false,
				},
			});

			if (shouldBeCurrent) {
				hasAssignedCurrentToNewShare = true;
			}
		}
	}
}

/**
 * SHIELD: plans — add somebody to an organisation on the system's behalf (a
 * Base316 team membership mirrored here). The caller has already checked
 * seats; this does what accepting an invitation does. Idempotent.
 */
export async function addOrganisationMemberAsSystem(organisationId: string, userId: string, invitedRoleId?: string | null) {
	if (refusesDemoUserTarget(userId, "organisation.invitation.move")) return { added: false };
	const existing = await prisma.organisationUser.findUnique({
		where: { organisationId_userId: { organisationId, userId } },
		select: { id: true },
	});
	if (existing) return { added: false };
	// SHIELD: invitations with a role — the role an outstanding invitation carried, else the default.
	const { joiningRoleFields } = await import("@/lib/rbac/roles");
	await prisma.organisationUser.create({
		data: {
			organisationId,
			userId,
			...(await joiningRoleFields(organisationId, invitedRoleId)),
			isCurrent: false,
		},
	});
	await assignUserToAllOrganisationProjects(organisationId, userId);
	await shareOrganisationDatabaseConfigs(organisationId, userId);
	return { added: true };
}

/**
 * SHIELD: agent identity coverage — raises the orphaned-owner alert for the
 * agents a departing member owned. Never throws; the daily job is the backstop.
 */
async function notifyAgentOwnerLeft(organisationId: string, userId: string) {
	try {
		const { onMemberLeftOrganisation } = await import("@/lib/platform/agent-authorization/ownership");
		await onMemberLeftOrganisation(organisationId, userId);
	} catch {
		// The member is removed either way.
	}
}

/**
 * SHIELD: plans — remove somebody on the system's behalf (a Base316 team
 * removal mirrored here). Never the organisation's creator or an owner: those
 * are changed in Shield360, not by a mirror.
 */
export async function removeOrganisationMemberAsSystem(organisationId: string, userId: string) {
	const organisation = await prisma.organisation.findUnique({
		where: { id: organisationId },
		select: { createdByUserId: true },
	});
	if (!organisation) return { removed: false, reason: "no-organisation" as const };
	const membership = await prisma.organisationUser.findUnique({
		where: { organisationId_userId: { organisationId, userId } },
		select: { id: true, role: true, isCurrent: true },
	});
	if (!membership) return { removed: false, reason: "not-member" as const };
	if (userId === organisation.createdByUserId || membership.role === "owner") {
		return { removed: false, reason: "owner-kept" as const };
	}
	await prisma.databaseConfigUser.deleteMany({
		where: { userId, databaseConfig: { project: { organisationId } } },
	});
	await prisma.organisationUser.delete({ where: { id: membership.id } });
	if (membership.isCurrent) {
		const next = await prisma.organisationUser.findFirst({ where: { userId }, orderBy: { createdAt: "asc" } });
		if (next) await prisma.organisationUser.update({ where: { id: next.id }, data: { isCurrent: true } });
	}
	// SHIELD: agent identity coverage — agents the member owned here are now orphaned.
	await notifyAgentOwnerLeft(organisationId, userId);
	return { removed: true, reason: "removed" as const };
}
