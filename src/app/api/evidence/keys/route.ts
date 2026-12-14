import { publishedEvidenceKeys } from "@/lib/platform/governance/evidence-package/signing";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/evidence/keys — public, no session.
//
// The Ed25519 public keys evidence packages are signed with, each with its
// key id: the current key first, then earlier ones kept after a rotation. A
// package's manifest names the key id it was signed with; an auditor checks
// the signature with that key, offline, without trusting this server's verify
// page. Public keys only; empty when no signing key is configured.

export async function GET() {
	return Response.json(
		{ data: { algorithm: "Ed25519", keys: publishedEvidenceKeys() } },
		{ headers: { "Cache-Control": "public, max-age=300" } }
	);
}
