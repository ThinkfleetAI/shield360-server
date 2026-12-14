import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import prisma from "@/lib/prisma";
import { syncEmailSecurityConnector } from "@/lib/platform/email-security/sync";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: Request) {
	if (!(await isValidCronJobRequest(request))) {
		return Response.json({ err: "Unauthorized" }, { status: 401 });
	}

	const connectors = await prisma.connectorInstance.findMany({
		where: { category: "email_security", status: "active" },
	});

	let scanned = 0;
	let threats = 0;
	const errors: string[] = [];

	for (const row of connectors) {
		const outcome = await syncEmailSecurityConnector(row).catch((e: Error) => ({
			ok: false as const,
			message: e.message,
		}));
		if (outcome.ok) {
			scanned++;
			threats += Number((outcome as Record<string, unknown>).threats || 0);
		} else {
			errors.push(`${row.id}: ${outcome.message}`);
		}
	}

	return Response.json({
		data: { connectors: connectors.length, scanned, threats, errors },
	});
}
