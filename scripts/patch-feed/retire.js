// Scheduled virtual patch auto-retire entrypoint.
//
// Posts to /api/security/virtual-patching/retire on the running server, which
// retires protections the Known CVEs screen switched on once their exposure is
// resolved (and switches back only what it set). The server decides
// everything; this script only knocks.

const API_URL = process.env.API_URL;
const CRON_ID = process.env.CRON_ID;

if (!API_URL || !CRON_ID) {
	console.error("[ERROR] Missing required environment variables for the virtual patch retire cron");
	process.exit(1);
}

async function tick() {
	try {
		const response = await fetch(`${API_URL}/api/security/virtual-patching/retire`, {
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
		console.log(`[${new Date().toISOString()}] Virtual patch retire:`, await response.json().catch(() => ({})));
	} catch (error) {
		console.error(`[${new Date().toISOString()}] Virtual patch retire error: ${error.message || error}`);
		process.exitCode = 1;
	}
}

tick();
