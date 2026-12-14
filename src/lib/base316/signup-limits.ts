import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { usesBase316 } from "@/lib/base316/config";
import { SIGNUP_LIMITS, numberFromEnv } from "@/lib/base316/plans";
import { clientAddress } from "@/lib/ratelimit/client-ip";
import { getLimiter } from "@/lib/ratelimit/limiter";
import type { OrganisationIntent } from "@/lib/billing/signup-limits";

// Sign-up throttles (hosted SaaS): the address must be verified and not
// disposable (signup-email.ts), then organisations created per client address
// and per email domain per day, and one free Personal organisation per
// person. Counters live in Redis (lib/ratelimit/limiter), shared by every pod.
// The address is the one the trusted proxy saw (client-ip.ts), never a header
// the client wrote; with none to believe, everyone shares one bucket.

const DAY_MS = 24 * 60 * 60 * 1000;

function domainOf(email: string): string | null {
	const at = email.lastIndexOf("@");
	const domain = at > 0 ? email.slice(at + 1).trim().toLowerCase() : "";
	return /^[a-z0-9.-]{1,253}$/.test(domain) ? domain : null;
}

export async function hostedSignupRefusal(input: {
	request: Request;
	userId: string;
	email: string;
	intent: OrganisationIntent;
}): Promise<Response | null> {
	if (!usesBase316()) return null;
	const m = getMessage();

	// Before any counter is spent: a disposable or unverified address never gets an organization.
	const { signupEmailRefusal } = await import("@/lib/base316/signup-email");
	const emailRefused = await signupEmailRefusal({ userId: input.userId, email: input.email });
	if (emailRefused) return emailRefused;

	if (input.intent === "personal") {
		const owned = await prisma.organisationPlan.count({
			where: {
				plan: "personal",
				organisation: { createdByUserId: input.userId, terminatedAt: null },
			},
		});
		if (owned >= SIGNUP_LIMITS.personalOrganisationsPerUser) {
			return Response.json({ err: m.PERSONAL_ORGANISATION_LIMIT }, { status: 409 });
		}
	}

	const limiter = getLimiter();
	const address = clientAddress(input.request.headers) ?? "unknown";
	const perAddress = numberFromEnv("SHIELD360_SIGNUP_PER_IP_PER_DAY", SIGNUP_LIMITS.perAddressPerDay);
	const byAddress = await limiter.consume(`signup:ip:${address}`, perAddress, DAY_MS);
	if (!byAddress.allowed) return refused(byAddress.resetMs);

	const domain = domainOf(input.email);
	if (domain && !SIGNUP_LIMITS.sharedDomains.includes(domain)) {
		const perDomain = numberFromEnv("SHIELD360_SIGNUP_PER_DOMAIN_PER_DAY", SIGNUP_LIMITS.perDomainPerDay);
		const byDomain = await limiter.consume(`signup:domain:${domain}`, perDomain, DAY_MS);
		if (!byDomain.allowed) return refused(byDomain.resetMs);
	}
	return null;
}

function refused(resetMs: number) {
	return Response.json(
		{ err: getMessage().ORGANISATION_SIGNUP_RATE_LIMITED },
		{ status: 429, headers: { "retry-after": String(Math.ceil(resetMs / 1000)) } }
	);
}
