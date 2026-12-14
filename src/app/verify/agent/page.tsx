import getMessage from "@/constants/messages";
import VerifyAgent from "./verify-agent";

// SHIELD: agent passports — a public page where anyone an agent called checks
// its passport with this issuer. No sign-in: a receiver checking one by hand
// often has no account here. It calls the public /api/agent-passports/verify
// route; nothing on the page reads a session. Like /evidence/verify, it is
// outside the middleware matcher.

export const metadata = { title: getMessage().AGENT_VERIFY_PAGE_TITLE };

export default function VerifyAgentPage() {
	return <VerifyAgent />;
}
