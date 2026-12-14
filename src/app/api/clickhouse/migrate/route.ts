import { runClickhouseMigrations } from "@/lib/platform/clickhouse/helpers";
import asaw from "@/utils/asaw";
import { isValidCronJobRequest } from "@/helpers/server/cron-auth";

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) {
		return Response.json({ error: "Forbidden" }, { status: 403 });
	}

	const [err, res] = await asaw(runClickhouseMigrations());
	if (err)
		return Response.json(err, {
			status: 400,
		});

	return Response.json(res);
}
