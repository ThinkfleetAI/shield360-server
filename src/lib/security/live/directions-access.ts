// SHIELD: one Live view — the permission each direction's data route asks
// for. Kept here so the directions route and its tests name the same keys as
// /api/security/live/map (inbound) and /api/traffic/live (outbound).

export const LIVE_DIRECTION_ACCESS = {
	inbound: "compliance.dataprotection.view",
	outbound: "observability.read",
} as const;
