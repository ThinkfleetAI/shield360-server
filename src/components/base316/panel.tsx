"use client";

import { Invoices, SubscriptionManager, TeamMembers } from "@base316/react";
import { toast } from "sonner";
import getMessage from "@/constants/messages";
// SHIELD: plans — Shield360's own plan picker in place of Base316's PricingTable.
import PlanPicker, { type BillingContext } from "./plan-picker";
import { Base316Session } from "./provider";

/**
 * SHIELD: plans — email the invitation, and say what happened. The invitation
 * exists either way; when no email went out (the deployment does not send
 * them, or sending failed) the inviter gets the link to send themselves,
 * rather than believing an email is on its way.
 */
export async function emailInvitation(email: string, token: string, acceptUrl?: string): Promise<void> {
	const m = getMessage();
	const link = (() => {
		const url = new URL(acceptUrl || "/invitation", window.location.origin);
		url.searchParams.set("invitation", token);
		return url.toString();
	})();
	const copy = {
		label: m.INVITATION_EMAIL_COPY_LINK,
		onClick: () => {
			void navigator.clipboard?.writeText(link).then(
				() => toast.success(m.INVITATION_LINK_COPIED),
				() => undefined
			);
		},
	};
	let body: { sent?: boolean; reason?: string; err?: string } = {};
	try {
		const res = await fetch("/api/organisation/invitation-email", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ email, token }),
		});
		body = await res.json().catch(() => ({}));
	} catch {
		body = {};
	}
	if (body.sent) {
		toast.success(m.INVITATION_EMAIL_SENT(email));
		return;
	}
	const message = body.reason === "disabled" ? m.INVITATION_EMAIL_DISABLED : body.err || m.INVITATION_EMAIL_NOT_SENT;
	toast.warning(message, { action: copy, duration: 20_000 });
}

/**
 * The Base316-owned settings screens.
 *
 * Each is Base316's own component rather than a Shield360 reimplementation of
 * it: members, plans and invoices are Base316's data, and a second rendering
 * of them here would be a copy to keep in step for no gain.
 *
 * Billing is one screen, not two. "What am I on", "what could I move to" and
 * "what have I been charged" are the same question asked three ways, and
 * `SubscriptionManager` alone answers only the first — somebody on no plan saw
 * "You are not subscribed to a plan" and had nowhere to go. `PricingTable` is
 * what renders the plans and takes the purchase.
 */
export function Base316Panel({
	surface,
	publishableKey,
	apiUrl,
	teamId,
	acceptUrl,
	billing,
}: {
	surface: "team" | "billing";
	publishableKey: string;
	apiUrl: string;
	/** SHIELD: plans — the organisation's Base316 tenant, so the right team is shown. */
	teamId?: string | null;
	/** SHIELD: plans — where an invitation link lands (/invitation). */
	acceptUrl?: string;
	/** SHIELD: plans (SaaS) — the tier held, from Shield360's plan record. */
	billing?: BillingContext;
}) {
	return (
		// SHIELD: plans — the billing components act on the organisation's own
		// Base316 tenant, not the person's oldest one.
		<Base316Session publishableKey={publishableKey} apiUrl={apiUrl} organizationId={teamId}>
			{surface === "team" ? (
				<TeamMembers
					organizationId={teamId || undefined}
					acceptUrl={acceptUrl}
					onInvited={({ email, token }) => {
						// SHIELD: plans — the server checks the invitation and sends
						// the email when invitation emails are on; either way the
						// inviter is told what happened.
						void emailInvitation(email, token, acceptUrl);
					}}
				/>
			) : null}
			{surface === "billing" ? (
				<div className="flex flex-col gap-6">
					{/* SHIELD: plans (SaaS) — where an add-on refused for want of a card points. */}
					<div id="billing-payment-method">
						<SubscriptionManager />
					</div>
					<PlanPicker current={billing} />
					<Invoices />
				</div>
			) : null}
		</Base316Session>
	);
}
