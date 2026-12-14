import { consoleLog } from "@/utils/log";

// SHIELD: Investigate an issue — start a turn right after the response is
// sent (Next.js `after`), so the person sees progress in seconds rather than
// at the next cron tick. Outside a request (tests, scripts) it runs in the
// background. Either way the cron picks it up if this run dies.

export async function startTurn(turnId: string): Promise<void> {
	const run = async () => {
		const { runIssueTurn } = await import("./runner");
		await runIssueTurn(turnId).catch((err: unknown) => consoleLog(`Issue investigation did not start: ${err instanceof Error ? err.name : "error"}`));
	};
	try {
		const { after } = await import("next/server");
		after(run);
	} catch {
		void run();
	}
}
