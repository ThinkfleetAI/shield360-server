/**
 * Next.js Instrumentation Hook
 * register() runs before the server answers its first request, so it does
 * only what must precede serving (entitlements). SHIELD: migrations, job
 * registration and the scheduler run after it, in initialise()
 * (src/lib/startup/node.ts, imported only in the Node.js runtime).
 */

export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		console.log("🚀 Starting server initialization...");

		try {
			// Before anything serves: a request that arrives with no provider
			// registered is treated as entitled, so registering late would give
			// away paid features for the length of the start-up.
			const { registerEntitlements } = await import("@/lib/base316/entitlements");
			if (await registerEntitlements()) {
				console.log("🔑 Entitlements are answered by Base316.");
			}
		} catch (error) {
			console.error("❌ Error registering entitlements:", error);
		}

		// SHIELD: the migrate role runs the migrations and nothing else, and
		// its exit status is the deploy's signal, so it waits for them.
		const { initialise, migrateTenants } = await import("@/lib/startup/node");
		if (process.env.SHIELD360_MIGRATE_ONLY === "true") {
			await migrateTenants();
			return;
		}

		// SHIELD: everything else runs after register() returns. Next.js holds
		// every request (probes included) until register() resolves, so work
		// awaited here kept new pods from answering (src/lib/startup/defer.ts).
		const { deferStartupWork } = await import("@/lib/startup/defer");
		deferStartupWork(initialise);
		console.log("✨ Server initialization complete");
	}
}
