// SHIELD: background telemetry query entrypoint.
//
// Posts to /api/telemetry-query-jobs/process on the running server, which runs
// queued background queries and removes expired results. The route refuses
// anything without the cron secret.

const API_URL = process.env.API_URL;
const CRON_ID = process.env.CRON_ID;

if (!API_URL || !CRON_ID) {
	console.error("[ERROR] Missing required environment variables for the telemetry query jobs cron");
	process.exit(1);
}

async function tick() {
	try {
		const response = await fetch(`${API_URL}/api/telemetry-query-jobs/process`, {
			method: "POST",
			redirect: "manual",
			headers: {
				"Content-Type": "application/json",
				"X-CRON-JOB": process.env.CRON_JOB_SECRET || "true",
				"X-CRON-ID": CRON_ID,
			},
			body: JSON.stringify({ cronId: CRON_ID }),
		});
		if (response.status >= 300 && response.status < 400) {
			throw new Error(`HTTP ${response.status} redirect to ${response.headers.get("location") || "?"}`);
		}
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		console.log(`[${new Date().toISOString()}] Telemetry query jobs:`, await response.json().catch(() => ({})));
	} catch (error) {
		console.error(`[${new Date().toISOString()}] Telemetry query jobs error: ${error.message || error}`);
		process.exitCode = 1;
	}
}

tick();
