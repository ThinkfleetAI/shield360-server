import { notFound } from "next/navigation";
import { Users } from "lucide-react";
import { usesBase316 } from "@/lib/base316/config";
import TeamManager from "@/components/(playground)/organisation/team-manager";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { PRIMARY_BACKGROUND } from "@/constants/common-classes";
import getMessage from "@/constants/messages";

/** The current organisation and the person viewing it. */
async function currentMembership(): Promise<{ organisationId: string; userId: string } | null> {
	try {
		const { getCurrentUser } = await import("@/lib/session");
		const user = await getCurrentUser();
		if (!user?.id) return null;
		const { default: prisma } = await import("@/lib/prisma");
		const membership = await prisma.organisationUser.findFirst({
			where: { userId: user.id, isCurrent: true },
			select: { organisationId: true },
		});
		return membership ? { organisationId: membership.organisationId, userId: user.id } : null;
	} catch {
		return null;
	}
}

export default async function Page() {
	if (!usesBase316()) {
		notFound();
	}

	// SHIELD: invitations with a role — Shield360's own members and roles. Base316's
	// team component had no roles, so everybody it invited joined as Owner.
	const current = await currentMembership();

	return (
		<div className="flex w-full flex-1 flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow="Settings"
				title="Team"
				description="Who can reach this organization, and the invitations still outstanding."
				icon={<Users className="h-4 w-4" />}
				tone="border-primary/20 bg-primary/10 text-primary dark:border-primary/30 dark:bg-primary/15"
			/>
			<div className="flex w-full grow overflow-auto p-4">
				{/* Capped: these controls are a form, and a form stretched across a
				    wide screen puts its label and its field too far apart to read
				    as one thing. */}
				<div className={`w-full max-w-3xl rounded-md p-4 ${PRIMARY_BACKGROUND}`}>
					{/* SHIELD: plans — members are free; the subscription counts monitored people. */}
					<p className="mb-4 text-xs text-stone-500 dark:text-stone-400" data-testid="team-pricing-note">
						{getMessage().TEAM_PRICING_NOTE}
					</p>
					{current ? (
						<TeamManager organisationId={current.organisationId} currentUserId={current.userId} />
					) : (
						<p className="text-sm text-stone-500 dark:text-stone-400">{getMessage().NO_ORGANISATION_SELECTED}</p>
					)}
				</div>
			</div>
		</div>
	);
}
