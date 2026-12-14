import prisma from "@/lib/prisma";
import { allows } from "@/lib/rbac/permissions";
import { withAddinAccess, type AddinCaller } from "@/lib/platform/office-addin/access";

export const dynamic = "force-dynamic";

// SHIELD: Shield360 for Microsoft 365 — who the add-in is connected as.
//
// GET /api/office-addin/me
//   The person (or, for an API key, the key's creator), the organisation,
//   project and environment the add-in works in, and which of its features
//   their role allows, so the add-in can explain a missing one up front.
//   Every feature route checks again.

const FEATURES = {
	check: "evaluation.run",
	prompts: "prompt.read",
	procedures: "context.read",
	request: "intake.submit",
	status: "inventory.read",
} as const;

async function GETHandler(_request: Request, caller: AddinCaller) {
	const [user, config] = await Promise.all([
		prisma.user.findUnique({ where: { id: caller.userId }, select: { name: true, email: true } }),
		prisma.databaseConfig.findUnique({
			where: { id: caller.databaseConfigId },
			select: { environment: true, project: { select: { name: true, organisation: { select: { name: true } } } } },
		}),
	]);
	const features = Object.fromEntries(Object.entries(FEATURES).map(([feature, key]) => [feature, allows(caller.permissions, key)]));
	return Response.json(
		{
			data: {
				via: caller.via,
				user: { name: user?.name || "", email: user?.email || "" },
				organisation: config?.project?.organisation?.name || "",
				project: config?.project?.name || "",
				environment: config?.environment || "",
				features,
			},
		},
		{ headers: { "Cache-Control": "no-store" } }
	);
}

export const GET = withAddinAccess("organisation.read", GETHandler);
