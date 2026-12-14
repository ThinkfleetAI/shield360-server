import getMessage from "@/constants/messages";
import { getVerifiedApiKeyDatabaseConfigId } from "@/helpers/server/api-key-binding";
import { demoEnabled, isDemoOrganisationId, isDemoUserId } from "@/lib/demo/config";
import { logDemoRefusal } from "@/lib/demo/log";

// SHIELD: the demo organisation is read-only, enforced on the server.
//
// Where it is enforced (each is a choke point many routes already pass through):
//   - withAudit, before every change route runs, and the permission/access
//     wrappers for access keys that are not reads — both through
//     lib/licensing/enforcement.ts, which asks refuseDemoChange first;
//   - withDemoReadOnly, for the few change routes that reach neither (a
//     person's own profile, invitations, exports, the AI assistants);
//   - the coverage test (__tests__/app/api/demo-read-only-coverage.test.ts),
//     which fails when a new change route reaches none of these.
//
// Who is "in the demo": a request whose API key belongs to a demo database
// config, the shared demo user (always — decided from the session token, so a
// database fault cannot let it through), or anybody whose current organisation
// is the demo organisation. For anyone else a lookup fault lets the change go
// ahead: a demo setting must never take a paying customer's writes down.

export const DEMO_READ_ONLY_CODE = "demo_read_only";

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Signing in and out: every method under /api/auth. */
const AUTH_PREFIX = "/api/auth";
/**
 * Switching organisation: exactly POST /api/organisation/current/<id>. Not a
 * prefix, so PUT/DELETE and nested paths (which would reach the [id] routes
 * with id "current") are still refused. setCurrentOrganisation itself refuses
 * any organisation but the demo one for the demo user (lib/demo/membership.ts).
 */
const SWITCH_ORGANISATION = /^\/api\/organisation\/current\/[^/]+$/;

export function allowedInDemo(pathname: string, method = "POST"): boolean {
	if (pathname === AUTH_PREFIX || pathname.startsWith(`${AUTH_PREFIX}/`)) return true;
	return method.toUpperCase() === "POST" && SWITCH_ORGANISATION.test(pathname);
}

async function sessionUserId(): Promise<string | null> {
	try {
		const [{ getServerSession }, { authOptions }] = await Promise.all([
			import("next-auth/next"),
			import("@/app/auth"),
		]);
		const session = (await getServerSession(authOptions)) as { user?: { id?: unknown } } | null;
		return typeof session?.user?.id === "string" ? session.user.id : null;
	} catch {
		return null;
	}
}

async function organisationOfConfig(databaseConfigId: string): Promise<string | null> {
	const prisma = (await import("@/lib/prisma")).default;
	const config = await prisma.databaseConfig.findUnique({
		where: { id: databaseConfigId },
		select: { project: { select: { organisationId: true } } },
	});
	return config?.project?.organisationId ?? null;
}

async function currentOrganisationOf(userId: string): Promise<string | null> {
	const prisma = (await import("@/lib/prisma")).default;
	const membership = await prisma.organisationUser.findFirst({
		where: { userId, isCurrent: true },
		select: { organisationId: true },
	});
	return membership?.organisationId ?? null;
}

async function decide(request: Request): Promise<boolean> {
	// SHIELD: the verified key binding, never the header alone.
	const boundConfig = await getVerifiedApiKeyDatabaseConfigId(request);
	if (boundConfig) {
		try {
			return isDemoOrganisationId(await organisationOfConfig(boundConfig));
		} catch {
			return false;
		}
	}
	const userId = await sessionUserId();
	if (!userId) return false;
	if (isDemoUserId(userId)) return true;
	try {
		return isDemoOrganisationId(await currentOrganisationOf(userId));
	} catch {
		return false;
	}
}

// One decision per request, however many wrappers ask.
const decisions = new WeakMap<object, Promise<boolean>>();

/** Whether this request acts in the demo organisation. False whenever the demo is off. */
export function isDemoRequest(request: Request): Promise<boolean> {
	if (!demoEnabled()) return Promise.resolve(false);
	if (!request || typeof request !== "object") return decide(request);
	let pending = decisions.get(request);
	if (!pending) {
		pending = decide(request);
		decisions.set(request, pending);
	}
	return pending;
}

function pathOf(request: Request): string {
	try {
		return new URL(request.url).pathname;
	} catch {
		return "";
	}
}

const methodOf = (request: Request) => (typeof request?.method === "string" ? request.method.toUpperCase() : "POST");

export const demoReadOnlyResponse = () =>
	Response.json({ err: getMessage().DEMO_READ_ONLY_REFUSED, code: DEMO_READ_ONLY_CODE }, { status: 403 });

export const demoAiDisabledResponse = () =>
	Response.json({ err: getMessage().DEMO_AI_DISABLED, code: DEMO_READ_ONLY_CODE }, { status: 403 });

/** A 403 when the request would change something in the demo organisation, else null. */
export async function refuseDemoChange(request: Request): Promise<Response | null> {
	if (!demoEnabled()) return null;
	if (READ_METHODS.has(methodOf(request))) return null;
	const path = pathOf(request);
	if (allowedInDemo(path, methodOf(request))) return null;
	if (!(await isDemoRequest(request))) return null;
	logDemoRefusal(`${methodOf(request)} ${path}`, "the demo is read-only");
	return demoReadOnlyResponse();
}

type RouteHandler = (request: any, context: any) => Promise<Response> | Response;

/**
 * For a change route outside the shared choke points: refuses every change in
 * the demo organisation. `ai` marks a route that calls a paid model, so the
 * refusal says why the assistant is unavailable rather than "read-only".
 * `allMethods` also refuses GET/HEAD/OPTIONS, for a handler that changes
 * something even when asked to read (an OAuth start or callback, a "health
 * check" that syncs) — the choke points let every read through.
 */
export function withDemoReadOnly<THandler>(handler: THandler, options: { ai?: boolean; allMethods?: boolean } = {}): THandler {
	const inner = handler as unknown as RouteHandler;
	const wrapped = async (request: Request, context: any) => {
		const guarded = options.allMethods || !READ_METHODS.has(methodOf(request));
		if (demoEnabled() && guarded && (await isDemoRequest(request))) {
			logDemoRefusal(`${methodOf(request)} ${pathOf(request)}`, options.ai ? "AI features are off in the demo" : "the demo is read-only");
			return options.ai ? demoAiDisabledResponse() : demoReadOnlyResponse();
		}
		return inner(request, context);
	};
	return wrapped as unknown as THandler;
}

/** Whether the signed-in person is looking at the demo organisation (the banner asks). */
export async function isDemoSession(): Promise<boolean> {
	if (!demoEnabled()) return false;
	return decide(new Request("http://demo.local/"));
}
