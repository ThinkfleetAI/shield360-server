import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";

// The one database config a customer must never be linked to.
//
// In the cloud edition the seed's "Default DB" is the platform's shared
// database — the one every tenant's data is isolated *from*. Nobody but its
// creator belongs on it. Every path that links a person to a config (sharing,
// joining an organisation, the seed's own sweep) has to refuse it, because one
// of them did not, and a customer ended up a member of the platform's
// organisation, reading its database.
//
// Self-hosted there is one tenant and the question does not arise, so this
// answers false there and costs nothing.
//
// Its own module rather than a helper in db-config: organisation.ts and
// db-config.ts each need it and already import one another.

export async function refusesPlatformConfigLink(
	databaseConfigId: string,
	userId: string
): Promise<boolean> {
	const { isCloudEdition } = await import("@/lib/edition");
	if (!isCloudEdition()) return false;

	const host = process.env.INIT_DB_HOST;
	if (!host) return false;

	const config = await prisma.databaseConfig.findUnique({
		where: { id: databaseConfigId },
		select: { host: true, database: true, createdByUserId: true },
	});
	if (!config) return false;

	const isPlatform =
		config.host === host && config.database === (process.env.INIT_DB_DATABASE || "default");
	if (!isPlatform || config.createdByUserId === userId) return false;

	consoleLog(`Refused to link user ${userId} to the platform database config ${databaseConfigId}.`);
	return true;
}
