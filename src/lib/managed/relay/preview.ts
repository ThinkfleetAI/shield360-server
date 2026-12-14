import { managedProviders } from "@/lib/managed/providers";
import { buildBatchSummary } from "@/lib/managed/relay/sender";
import { isRelayOptIn } from "@/lib/managed/relay/redaction";
import { relayLicence } from "@/lib/managed/relay/store";

// SHIELD: managed relay — the preview Settings shows: what the next full
// batch would carry, from the sender's own builder and redaction, with the
// envelope fields but no signature, key or enrolment code.

const db = async () => (await import("@/lib/prisma")).default;

export async function relayPreview(organisationId: string, optIns: string[] | null, now = new Date()) {
	const prisma = await db();
	const row = await prisma.managedRelay.findUnique({
		where: { organisationId },
		select: { providerKey: true, customerId: true, optIns: true, seq: true, keyPinnedAt: true, pendingAcks: true },
	});
	const chosen = (optIns ?? row?.optIns ?? []).filter(isRelayOptIn);
	const providerKey = row?.providerKey ?? managedProviders()[0]?.key ?? "shield360";
	const { summary } = await buildBatchSummary({ organisationId, providerKey, optIns: chosen, fullSentAt: null }, now, true);
	const licence = await relayLicence();
	return {
		connected: !!row,
		optIns: chosen,
		batch: {
			v: 1,
			kind: "batch",
			customerId: row?.customerId ?? null,
			seq: (row?.seq ?? 0) + 1,
			issuedAt: now.toISOString(),
			publicKeyIncluded: !row?.keyPinnedAt,
			licence: licence.ok ? licence.licence : null,
			acks: Array.isArray(row?.pendingAcks) ? row.pendingAcks : [],
			summary,
		},
		bytes: Buffer.byteLength(JSON.stringify(summary), "utf8"),
	};
}
