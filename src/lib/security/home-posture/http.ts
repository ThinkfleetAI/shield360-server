import getMessage from "@/constants/messages";
import type { PostureAccess } from "./read";
import { isPostureRange, POSTURE_PARTS, type PosturePart, type PostureRange } from "./shared";

// SHIELD: home posture — the route's query and what the caller's role reaches.
// Not knowing is not permission.

export const POSTURE_PART_ACCESS = { alerts: "alerts.read", fleet: "collector.read", connectors: "connector.read", findings: "managed_findings.read" } as const;

export type PostureQuery = { range: PostureRange; parts: PosturePart[] };

/** ?range= (default 7d) and ?parts= (comma-separated; default all). Anything else is refused. */
export function parsePostureQuery(params: URLSearchParams): [string | null, PostureQuery | null] {
	const m = getMessage();
	for (const key of Array.from(params.keys())) if (key !== "range" && key !== "parts") return [m.MALFORMED_INPUTS, null];
	const rawRange = params.get("range");
	if (rawRange !== null && !isPostureRange(rawRange)) return [m.HOME_POSTURE_BAD_RANGE, null];
	const rawParts = params.get("parts");
	let parts: PosturePart[] = [...POSTURE_PARTS];
	if (rawParts !== null) {
		const named = rawParts.split(",").map((p) => p.trim());
		if (!named.length || named.some((p) => !(POSTURE_PARTS as readonly string[]).includes(p))) return [m.HOME_POSTURE_BAD_PARTS, null];
		parts = Array.from(new Set(named)) as PosturePart[];
	}
	return [null, { range: (rawRange as PostureRange | null) ?? "7d", parts }];
}

export async function homePostureAccess(request: Request): Promise<PostureAccess> {
	try {
		const { allows, currentPrincipal } = await import("@/lib/rbac/permissions");
		const grants = (await currentPrincipal(request))?.permissions;
		const may = (key: string) => !!grants && allows(grants, key);
		return {
			alerts: may(POSTURE_PART_ACCESS.alerts),
			fleet: may(POSTURE_PART_ACCESS.fleet),
			connectors: may(POSTURE_PART_ACCESS.connectors),
			findings: may(POSTURE_PART_ACCESS.findings),
		};
	} catch {
		return { alerts: false, fleet: false, connectors: false, findings: false };
	}
}
