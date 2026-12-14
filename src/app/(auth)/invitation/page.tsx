import { notFound } from "next/navigation";
import { base316Config, usesBase316 } from "@/lib/base316/config";
import { InvitationAcceptance } from "@/components/base316/invitation-acceptance";

// SHIELD: plans — where a Base316 team invitation link lands (hosted SaaS
// only). Base316's <AcceptInvitation /> reads the token from the link, shows
// what it is for, and accepts it once the person is signed in; the membership
// then reaches Shield360 through the organization.member_added webhook.

export default function Page() {
	if (!usesBase316()) notFound();
	const { publishableKey, apiUrl } = base316Config();
	return <InvitationAcceptance publishableKey={publishableKey} apiUrl={apiUrl} />;
}
