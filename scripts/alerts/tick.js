// Alerts job entrypoint: evaluate, deliver or retention, by ALERTS_ROUTE.
//
// Posts to that cron-only route on the running server, which does the work.
// The route refuses anything without the cron secret.

const API_URL = process.env.API_URL;
const CRON_ID = process.env.CRON_ID;
const ROUTES = new Set(["/api/alerting/cron/evaluate", "/api/alerting/cron/deliver", "/api/alerting/cron/retention"]);
const ROUTE = process.env.ALERTS_ROUTE;

if (!API_URL || !CRON_ID || !ROUTES.has(ROUTE)) {
	console.error("[ERROR] Missing or unknown environment variables for the alerts cron");
	process.exit(1);
}

async function tick() {
	try {
		const response = await fetch(`${API_URL}${ROUTE}`, {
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
		console.log(`[${new Date().toISOString()}] ${CRON_ID}:`, await response.json().catch(() => ({})));
	} catch (error) {
		console.error(`[${new Date().toISOString()}] ${CRON_ID} error: ${error.message || error}`);
		process.exitCode = 1;
	}
}

tick();
