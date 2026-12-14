import { demoEnabled, demoOrganisationId, demoUserId } from "@/lib/demo/config";
import { logDemoRefusal } from "@/lib/demo/log";

// SHIELD: signing a visitor in to the public demo.
//
// The "demo" credentials provider (app/auth.ts) takes no input at all: there
// is no email, password or id a visitor can send that changes who they become.
// It always answers with the one user the deployment names, and only after
// checking that user is still exactly what the demo needs:
//
//   - it exists, and its only membership is the demo organisation — so no
//     mistake in the data (an invitation accepted, a membership added by hand)
//     can turn "Try the demo" into a way into somebody else's organisation;
//   - no sign-in method is linked to it (no Account rows, no password) — so it
//     stays a synthetic identity nobody owns.
//
// Anything else refuses, loudly in the log.
//
// Sign-ins are limited per caller address first (SHIELD360_DEMO_SIGNINS_PER_IP_
// PER_HOUR, default 10 — one visitor needs one), using only the address the
// trusted load balancer recorded (lib/ratelimit/client-ip.ts), so a client
// cannot mint itself fresh allowances with a forged header. A platform-wide
// hourly cap (SHIELD360_DEMO_SIGNINS_PER_HOUR, default 5000) stays behind it as
// a circuit breaker; a caller refused per address does not use it up.
//
// SHIELD: gated demo — with SHIELD360_DEMO_GATED=1 a visitor also needs a demo
// pass, issued by the form on shield360.ai (lib/demo/leads.ts). It is checked
// here, in the provider, so calling the sign-in directly does not skip it.

export type DemoVisitor = { id: string; email: string; name: string | null };
type Env = Record<string, string | undefined>;
type SignInRequest = { headers?: Headers | Record<string, unknown> } | null | undefined;

const DEFAULT_SIGN_INS_PER_HOUR = 5000;
const DEFAULT_SIGN_INS_PER_ADDRESS_PER_HOUR = 10;
const HOUR_MS = 60 * 60 * 1000;

function positiveInteger(value: string | undefined, fallback: number): number {
	const configured = Number(value);
	return Number.isInteger(configured) && configured > 0 ? configured : fallback;
}

const signInsPerHour = (env: Env = process.env) =>
	positiveInteger(env.SHIELD360_DEMO_SIGNINS_PER_HOUR, DEFAULT_SIGN_INS_PER_HOUR);
const signInsPerAddressPerHour = (env: Env = process.env) =>
	positiveInteger(env.SHIELD360_DEMO_SIGNINS_PER_IP_PER_HOUR, DEFAULT_SIGN_INS_PER_ADDRESS_PER_HOUR);

function refuse(reason: string): null {
	logDemoRefusal("demo.sign-in", reason);
	return null;
}

/** Which limit, if any, says no. A limiter fault is not a refusal. */
async function withinLimits(request: SignInRequest): Promise<"ok" | "address" | "platform"> {
	try {
		const [{ getLimiter }, { clientAddress }] = await Promise.all([
			import("@/lib/ratelimit/limiter"),
			import("@/lib/ratelimit/client-ip"),
		]);
		const limiter = getLimiter();
		// Callers with no address the proxy vouches for share one bucket.
		const address = clientAddress(request?.headers) ?? "unknown";
		const perAddress = await limiter.consume(`demo:sign-in:${address}`, signInsPerAddressPerHour(), HOUR_MS);
		if (!perAddress.allowed) return "address";
		const platform = await limiter.consume("demo:sign-in", signInsPerHour(), HOUR_MS);
		if (!platform.allowed) return "platform";
	} catch {
		// A limiter fault must not take the demo down.
	}
	return "ok";
}

/** The demo user, when it is safe to sign a visitor in as it; otherwise null. */
export async function authorizeDemoVisitor(request?: SignInRequest, pass?: unknown): Promise<DemoVisitor | null> {
	if (!demoEnabled()) return null;
	const userId = demoUserId();
	const organisationId = demoOrganisationId();
	if (!userId || !organisationId) return null;

	const limited = await withinLimits(request);
	if (limited === "address") return refuse("this address reached its hourly limit");
	if (limited === "platform") return refuse("the platform-wide hourly cap is reached");

	const { demoGated, redeemDemoPass } = await import("@/lib/demo/leads");
	if (demoGated() && !(await redeemDemoPass(pass).catch(() => null))) {
		return refuse("no valid demo pass");
	}

	try {
		const prisma = (await import("@/lib/prisma")).default;
		const user = await prisma.user.findUnique({
			where: { id: userId },
			select: { id: true, email: true, name: true, password: true },
		});
		if (!user) return refuse("the demo user does not exist");
		if (user.password) return refuse("the demo user has a password");

		const linked = await prisma.account.count({ where: { userId } });
		if (linked > 0) return refuse("a sign-in method is linked to the demo user");

		const memberships = await prisma.organisationUser.findMany({
			where: { userId },
			select: { id: true, organisationId: true, isCurrent: true },
		});
		if (memberships.length !== 1 || memberships[0].organisationId !== organisationId) {
			return refuse("the demo user must belong to the demo organization and nothing else");
		}
		if (!memberships[0].isCurrent) {
			await prisma.organisationUser.update({ where: { id: memberships[0].id }, data: { isCurrent: true } });
		}
		return { id: user.id, email: user.email, name: user.name };
	} catch (error) {
		return refuse(error instanceof Error ? error.message : String(error));
	}
}
