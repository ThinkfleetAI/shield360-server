import getMessage from "@/constants/messages";
import { isCloudEdition } from "@/lib/edition";

// Who may see and configure the collectors the OpAMP server manages.
//
// The OpAMP server has no tenants: it manages the collectors that report to
// it. An installed deployment's collectors are its own, so its fleet
// permissions decide. In the cloud edition the only collector reporting to it
// is Shield360's own ingest collector, which receives every organisation's
// telemetry; a customer reading its configuration, or pushing one, would be
// reading or rerouting everyone's data. So in that edition the Fleet Hub
// routes refuse everyone but a platform administrator, whatever their role.
//
// This is the server's rule; hiding the page is presentation.

/** The refusal a Fleet Hub request gets, or null when it may go ahead. */
export async function refusePlatformCollectorAccess(): Promise<Response | null> {
	if (!isCloudEdition()) return null;
	// Loaded here: only the cloud needs the session stack.
	const [{ getCurrentUser }, { isPlatformAdminUser }] = await Promise.all([import("@/lib/session"), import("./platform-admin")]);
	const user = await getCurrentUser().catch(() => null);
	if (await isPlatformAdminUser(user)) return null;
	return Response.json({ err: getMessage().FLEET_HUB_PLATFORM_ONLY }, { status: 403 });
}

type Handler = (request: Request, context: any) => Promise<Response>;

/** Runs the handler only when the caller may reach the platform's collectors. */
export function withPlatformCollectorAccess<T extends Handler>(handler: T): T {
	const wrapped = async (request: Request, context: any) => (await refusePlatformCollectorAccess()) || handler(request, context);
	return wrapped as T;
}
