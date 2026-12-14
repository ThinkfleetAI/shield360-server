import { isCloudEdition } from "@/lib/edition";
import type { PillarUsageView } from "@/lib/billing/pillars";

// SHIELD: four-pillar billing — the neutral extension point Settings → Billing
// reads. Self-hosted (and the community edition) has everything included:
// no meters, no Base316, so the answer is "self_hosted" without loading any
// billing code. The hosted SaaS answers its per-pillar view
// (lib/base316/pillar-usage.ts).

export async function pillarUsage(organisationId: string): Promise<PillarUsageView> {
	if (!isCloudEdition()) return { mode: "self_hosted" };
	const { pillarUsageView } = await import("@/lib/base316/pillar-usage");
	return pillarUsageView(organisationId);
}
