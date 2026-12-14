// SIEM export entrypoint.
//
// Posts to /api/integrations/siem/run on the running server, which sends
// every due destination the security events that arrived since its cursor.
// Every minute; a tick with no destinations does nothing.

const API_URL = process.env.API_URL;
const CRON_ID = process.env.CRON_ID;

if (!API_URL || !CRON_ID) {
	console.error("[ERROR] Missing required environment variables for SIEM export cron");
	process.exit(1);
}

async function tick() {
	try {
		const response = await fetch(`${API_URL}/api/integrations/siem/run`, {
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
		console.log(`[${new Date().toISOString()}] SIEM export tick:`, await response.json().catch(() => ({})));
	} catch (error) {
		console.error(`[${new Date().toISOString()}] SIEM export tick error: ${error.message || error}`);
	}
}

tick();
