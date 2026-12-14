// SHIELD: email connectors — the scheduled run (every minute): subscriptions,
// watches, the fallback read and the queue of announced messages.
//
// Posts to /api/security/email-connectors/cron on the running server, which does the work.
// Cron-only: the route refuses anything without the cron secret.

const API_URL = process.env.API_URL;
const CRON_ID = process.env.CRON_ID;

if (!API_URL || !CRON_ID) {
	console.error("[ERROR] Missing required environment variables for the email connectors cron");
	process.exit(1);
}

async function tick() {
	try {
		const response = await fetch(`${API_URL}/api/security/email-connectors/cron`, {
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
		console.log(`[${new Date().toISOString()}] Email connectors tick:`, await response.json().catch(() => ({})));
	} catch (error) {
		console.error(`[${new Date().toISOString()}] Email connectors tick error: ${error.message || error}`);
		process.exitCode = 1;
	}
}

tick();
