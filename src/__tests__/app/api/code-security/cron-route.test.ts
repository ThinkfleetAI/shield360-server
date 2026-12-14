const runAll = jest.fn(async () => ({ environments: 2, apps: 3, saved: 3, incomplete: 0, failed: 0 }));
jest.mock("@/helpers/server/cron-auth", () => ({ isValidCronJobRequest: (r: Request) => r.headers.get("X-CRON-JOB") === "ok" }));
jest.mock("@/lib/security/code/runtime-sca", () => ({ runRuntimeScaForAll: () => runAll() }));
jest.mock("@/lib/security/code/repo-scan", () => ({ scanOptedInRepositories: async () => ({ scanned: 1, ok: 1, failed: 0, skippedOrganisations: 0 }) }));

import { POST } from "@/app/api/code-security/cron/route";

describe("POST /api/code-security/cron", () => {
	it("runs the daily match only with the cron secret", async () => {
		expect((await POST(new Request("http://localhost/api/code-security/cron", { method: "POST" }))).status).toBe(401);
		expect(runAll).not.toHaveBeenCalled();
		const res = await POST(new Request("http://localhost/api/code-security/cron", { method: "POST", headers: { "X-CRON-JOB": "ok" } }));
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ runtime: { saved: 3 }, repositories: { scanned: 1 } });
	});
});
