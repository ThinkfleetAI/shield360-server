// A 402 carrying `upgrade: true` is a plan saying no (hosted SaaS only). The
// client helpers announce it with a window event, and the upgrade prompt
// listens. Nothing else is announced, and nothing is ever sent in CE, whose
// routes never answer 402.

export const UPGRADE_REQUIRED_EVENT = "shield360:upgrade-required";

export type UpgradeRequiredDetail = { message?: string; limit?: string };

export function announceIfUpgradeRequired(status: number, body: unknown): void {
	if (status !== 402 || typeof window === "undefined") return;
	if (!body || typeof body !== "object" || (body as { upgrade?: unknown }).upgrade !== true) return;
	const { err, error, limit } = body as { err?: unknown; error?: unknown; limit?: unknown };
	const message = typeof err === "string" ? err : typeof error === "string" ? error : undefined;
	window.dispatchEvent(
		new CustomEvent<UpgradeRequiredDetail>(UPGRADE_REQUIRED_EVENT, {
			detail: { message, limit: typeof limit === "string" ? limit : undefined },
		})
	);
}
