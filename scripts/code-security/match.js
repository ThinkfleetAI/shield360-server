// SHIELD: code security — the daily dependency match entrypoint.
//
// Posts to /api/code-security/cron on the running server, which matches the
// packages every app reported, and every opted-in repository's lock files,
// against OSV, so advisories published since the last run appear.

const API_URL = process.env.API_URL;
const CRON_ID = process.env.CRON_ID;

if (!API_URL || !CRON_ID) {
	console.error("[ERROR] Missing required environment variables for the code security cron");
	process.exit(1);
}

async function tick() {
	try {
		const response = await fetch(`${API_URL}/api/code-security/cron`, {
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
		console.log(`[${new Date().toISOString()}] Code security match:`, await response.json().catch(() => ({})));
	} catch (error) {
		console.error(`[${new Date().toISOString()}] Code security match error: ${error.message || error}`);
		process.exitCode = 1;
	}
}

tick();
