// Chat-health cron entrypoint.
//
// Posts to /api/chat/health on the running Next.js server, which probes every
// tenant's configured Rex model with a one-token call and logs the ones that
// do not answer. Over HTTP so the probe reuses the server's provider clients
// and vault access instead of cold-starting them in the cron.

const API_URL = process.env.API_URL;
const CRON_ID = process.env.CRON_ID;

if (!API_URL || !CRON_ID) {
	console.error("[ERROR] Missing required environment variables for chat health cron");
	process.exit(1);
}

async function tick() {
	console.log(`[${new Date().toISOString()}] Starting chat health tick`);
	try {
		const response = await fetch(`${API_URL}/api/chat/health`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				// Matches the middleware cron-auth check: the configured secret
				// when present, else the literal "true" the keyless self-hosted
				// path accepts.
				"X-CRON-JOB": process.env.CRON_JOB_SECRET || "true",
				"X-CRON-ID": CRON_ID,
			},
			body: JSON.stringify({ cronId: CRON_ID }),
		});
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		const body = await response.json().catch(() => ({}));
		console.log(`[${new Date().toISOString()}] Chat health tick result:`, body);
	} catch (error) {
		console.error(`[${new Date().toISOString()}] Chat health tick error: ${error.message || error}`);
	}
}

tick();
