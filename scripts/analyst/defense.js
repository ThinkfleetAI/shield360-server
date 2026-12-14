// SHIELD: AI Defense entrypoint (log patterns, missed-threat detectors).
//
// Posts to CRON_ROUTE (an /api/analyst/* cron-only route) on the running
// server, which does a few bounded units of work per tick. The route
// refuses anything without the cron secret.

const API_URL = process.env.API_URL;
const CRON_ID = process.env.CRON_ID;
const CRON_ROUTE = process.env.CRON_ROUTE;

if (!API_URL || !CRON_ID || !CRON_ROUTE || !/^\/api\/analyst\/[a-z0-9/-]+$/.test(CRON_ROUTE)) {
	console.error("[ERROR] Missing required environment variables for the AI Defense cron");
	process.exit(1);
}

async function tick() {
	try {
		const response = await fetch(`${API_URL}${CRON_ROUTE}`, {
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
		console.log(`[${new Date().toISOString()}] AI Defense ${CRON_ID}:`, await response.json().catch(() => ({})));
	} catch (error) {
		console.error(`[${new Date().toISOString()}] AI Defense ${CRON_ID} error: ${error.message || error}`);
		process.exitCode = 1;
	}
}

tick();
