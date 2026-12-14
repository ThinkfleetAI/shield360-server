"use client";

import { ArrowRight, User, Users } from "lucide-react";
import getMessage from "@/constants/messages";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

// SHIELD: plans — the hosted SaaS's first choice: a free Personal workspace
// for one person, or a team organisation whose plan is chosen on Settings →
// Billing. Shown only in the hosted SaaS; other editions keep the original form.

export function PlanChoice({
	orgName,
	onOrgNameChange,
	onJustMe,
	onTeam,
	isJustMeBusy,
	isTeamBusy,
	disabled,
	error,
}: {
	orgName: string;
	onOrgNameChange: (value: string) => void;
	onJustMe: () => void;
	onTeam: () => void;
	isJustMeBusy: boolean;
	isTeamBusy: boolean;
	disabled?: boolean;
	error?: string | null;
}) {
	const m = getMessage();
	const busy = disabled || isJustMeBusy || isTeamBusy;
	return (
		<div className="space-y-3">
			<div className="grid gap-3 md:grid-cols-2">
				<section className="flex flex-col rounded-xl border border-stone-200 bg-white p-5 shadow-xs dark:border-stone-800 dark:bg-stone-900">
					<div className="flex items-center gap-2 text-stone-950 dark:text-stone-50">
						<User className="h-5 w-5 text-primary" />
						<h2 className="text-base font-semibold">{m.ONBOARDING_JUST_ME_TITLE}</h2>
					</div>
					<p className="mt-2 flex-1 text-sm leading-6 text-stone-600 dark:text-stone-300">{m.ONBOARDING_JUST_ME_DESCRIPTION}</p>
					<Button className="mt-4" variant="outline" onClick={onJustMe} disabled={busy}>
						{isJustMeBusy ? m.SETTING_UP : m.ONBOARDING_JUST_ME_ACTION}
					</Button>
				</section>
				<section className="flex flex-col rounded-xl border border-primary/40 bg-primary/5 p-5 shadow-xs dark:border-primary/50 dark:bg-primary/10">
					<div className="flex items-center gap-2 text-stone-950 dark:text-stone-50">
						<Users className="h-5 w-5 text-primary" />
						<h2 className="text-base font-semibold">{m.ONBOARDING_TEAM_TITLE}</h2>
					</div>
					<p className="mt-2 text-sm leading-6 text-stone-600 dark:text-stone-300">{m.ONBOARDING_TEAM_DESCRIPTION}</p>
					<div className="mt-3 space-y-2">
						<Label htmlFor="team-org-name">{m.ORGANISATION_NAME}</Label>
						<Input
							id="team-org-name"
							placeholder={m.ORGANISATION_NAME_PLACEHOLDER}
							value={orgName}
							onChange={(event) => onOrgNameChange(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Enter" && orgName.trim()) onTeam();
							}}
						/>
					</div>
					<Button className="mt-4" onClick={onTeam} disabled={busy || !orgName.trim()}>
						{isTeamBusy ? m.CREATING : m.ONBOARDING_TEAM_ACTION}
						{!isTeamBusy && <ArrowRight className="ml-2 h-4 w-4" />}
					</Button>
				</section>
			</div>
			{error ? (
				<p role="alert" className="text-sm text-destructive">
					{error}
				</p>
			) : null}
		</div>
	);
}
