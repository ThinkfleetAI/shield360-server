import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runAccountProtectionEvaluation } from "@/lib/platform/account-protection/cron";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: Request) {
	if (!(await isValidCronJobRequest(request))) {
		return Response.json({ err: "Unauthorized" }, { status: 401 });
	}

	const result = await runAccountProtectionEvaluation();
	return Response.json({ data: result });
}
