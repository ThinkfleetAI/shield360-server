import getMessage from "@/constants/messages";
import { parseVerifyBody, readBodyCapped, verifyEvidence } from "@/lib/platform/governance/evidence-package/verify";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/evidence/verify — public, no session.
//
//   { manifest: "<manifest.json exactly as in the package>",
//     signature?: "<manifest.sig as base64, or signature.json's text>" }
//
// Says whether the signature over the manifest is good under the key it
// names, and whether this server generated a package with that id and that
// exact manifest. Changes nothing and reads nothing but the package record.
// File hashes are checked offline against the manifest (see the docs).
//
// Public, so the body is read through a capped reader: at most 2 MB however
// it is sent (a chunked body declares no length), refused with 413 beyond.

export async function POST(request: Request) {
	const m = getMessage();
	const text = await readBodyCapped(request).catch(() => null);
	if (text === null) return Response.json({ err: m.EVIDENCE_VERIFY_NO_MANIFEST }, { status: 413 });
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const [inputErr, input] = parseVerifyBody(body);
	if (inputErr || !input) return Response.json({ err: inputErr }, { status: 400 });
	try {
		const [err, result] = await verifyEvidence(input);
		if (err || !result) return Response.json({ err }, { status: 400 });
		return Response.json({ data: result }, { headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		consoleLog(`Evidence verification failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}
