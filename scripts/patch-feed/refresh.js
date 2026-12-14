// Scheduled CVE protection feed pull entrypoint.
//
// Posts to /api/security/patch-feed/refresh on the running server, which
// fetches the signed feed from SHIELD360_PATCH_FEED_URL, verifies it and
// stores it. The server decides everything; this script only knocks.

const API_URL = process.env.API_URL;
const CRON_ID = process.env.CRON_ID;

if (!API_URL || !CRON_ID) {
	console.error("[ERROR] Missing required environment variables for the patch feed refresh cron");
	process.exit(1);
}

async function tick() {
	try {
		const response = await fetch(`${API_URL}/api/security/patch-feed/refresh`, {
			method: "POST",
			redirect: "manual",
			headers: {
				"Content-Type": "application/json",
				// Matches the middleware cron-auth check: the configured secret
				// when present, else the literal "true" the keyless path accepts.
				"X-CRON-JOB": process.env.CRON_JOB_SECRET || "true",
				"X-CRON-ID": CRON_ID,
			},
			body: JSON.stringify({ cronId: CRON_ID }),
		});
		if (response.status >= 300 && response.status < 400) {
			throw new Error(`HTTP ${response.status} redirect to ${response.headers.get("location") || "?"}`);
		}
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		console.log(`[${new Date().toISOString()}] Patch feed refresh:`, await response.json().catch(() => ({})));
	} catch (error) {
		console.error(`[${new Date().toISOString()}] Patch feed refresh error: ${error.message || error}`);
	}
}

tick();
