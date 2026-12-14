import { inviteUserToOrganisation } from "@/lib/organisation";
import asaw from "@/utils/asaw";
import getMessage from "@/constants/messages";
import { isPlanLimitError } from "@/lib/billing/limits";
// SHIELD: audited, and refused while a self-hosted licence is read-only.
import { withAudit } from "@/lib/audit/route";

// Email validation regex - using a safer pattern that avoids ReDoS vulnerability
// This pattern is more restrictive but safe from catastrophic backtracking
const EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

async function POSTHandler(
	request: Request,
	{ params }: { params: Promise<{ id: string }> }
) {
	const { id } = await params;
	// SHIELD: malformed JSON is a 400, not an unhandled throw.
	let formData: { emails?: unknown; roleId?: unknown };
	try {
		formData = await request.json();
	} catch {
		return Response.json(getMessage().MALFORMED_INPUTS, { status: 400 });
	}
	const { emails } = formData || {};
	// SHIELD: invitations with a role — the role they join with (checked in inviteUserToOrganisation).
	const roleId = formData?.roleId;

	if (!emails || !Array.isArray(emails) || emails.length === 0) {
		return Response.json("At least one email is required", {
			status: 400,
		});
	}

	// SHIELD: one at a time, so a batch cannot race past the plan's seat count.
	const inviteOne = async (email: string) => {
		// Validate email format and content before processing
		const trimmedEmail = typeof email === "string" ? email.trim() : "";
		
		if (!trimmedEmail) {
			return {
				email: email,
				error: "Email cannot be empty",
				result: null,
			};
		}

		if (!EMAIL_REGEX.test(trimmedEmail)) {
			return {
				email: trimmedEmail,
				error: "Invalid email format",
				result: null,
			};
		}

		const [err, res] = await asaw(inviteUserToOrganisation(id, trimmedEmail, { roleId }));
		return {
			email: trimmedEmail,
			error: err ? String(err).replace(/^Error:\s*/, "").replace(/^PlanLimitError:\s*/, "") : null,
			result: res,
			// SHIELD: plans — over the hosted plan's seats.
			...(isPlanLimitError(err) ? { upgrade: true } : {}),
		};
	};
	const results: Awaited<ReturnType<typeof inviteOne>>[] = [];
	for (const email of emails) results.push(await inviteOne(email));

	// SHIELD: plans — nobody could be added because the seats are full.
	if (results.every((r) => r.error) && results.some((r) => "upgrade" in r)) {
		return Response.json(
			{ err: results.find((r) => "upgrade" in r)?.error, upgrade: true, limit: "seats", results },
			{ status: 402 }
		);
	}

	const hasErrors = results.some((r) => r.error);
	if (hasErrors) {
		return Response.json(results, {
			status: 207, // Multi-status
		});
	}

	return Response.json(results);
}

// SHIELD: audited; refused while a self-hosted licence is read-only (withAudit).
export const POST = withAudit(POSTHandler);
