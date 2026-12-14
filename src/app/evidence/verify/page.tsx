import getMessage from "@/constants/messages";
import VerifyEvidence from "./verify-evidence";

// SHIELD: evidence packages — a public page where anyone holding a package
// checks its manifest and signature against this server. No sign-in: the
// auditor checking a package often has no account here. It calls the public
// /api/evidence/verify route; nothing on the page reads a session.

export const metadata = { title: getMessage().EVIDENCE_VERIFY_PAGE_TITLE };

export default function VerifyEvidencePage() {
	return <VerifyEvidence />;
}
