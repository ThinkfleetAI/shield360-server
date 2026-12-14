import { cleanText, parseActionRequest, parsePlaybookTrigger, PLAYBOOK_TEMPLATES, type PlaybookTemplate } from "@/lib/managed/actions-policy";
import { ManagedError } from "@/lib/managed/grants";
import { FINDING_NOTE_MAX, parseFindingInput } from "@/lib/managed/policy";
import { decodeRelayToken, MAX_INBOUND_PER_RESPONSE, MAX_INBOUND_TOKEN_LENGTH, verifyInbound, type InboundPayload, type RelayAck } from "@/lib/managed/relay/protocol";
import { auditRelay, relaySwitchedOff } from "@/lib/managed/relay/store";
import { tierMayPropose, tierMayRunPlaybooks } from "@/lib/managed/tiers";
import { consoleLog } from "@/utils/log";

// SHIELD: managed relay — what the operator console sends back, applied here.
//
// Each message is checked end to end before anything happens: the console's
// signature against the key pinned from the connection string, that it names
// this organisation's customer id, that it is in date. It is then claimed
// once by its id (a resend, or a replay of a captured message, is answered
// with what became of the first and changes nothing) and applied through the
// same code the in-product provider routes use, with the same checks:
//
//   finding           parseFindingInput + createFinding (any tier)
//   action            parseActionRequest + createActionRequest (Guard, Guard+):
//                     a proposal the organisation approves or declines as any
//                     other; nothing runs here
//   playbook_trigger  parsePlaybookTrigger + triggerPlaybook (Guard+ only, a
//                     playbook the organisation pre-approved, inside its limits)
//   reply             recordFirstResponse: the provider's note on a finding
//
// The provider must still have a current grant here; the tier is the grant's
// as it is now, not what the console thinks. Every message, applied or
// refused, is audited "on behalf of" the provider.

const db = async () => (await import("@/lib/prisma")).default;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export type InboundRelay = { organisationId: string; customerId: string; consoleKey: string; providerKey: string };

type Applied = { outcome: "applied"; ref?: string } | { outcome: "refused"; reason: string };

const refused = (reason: string): Applied => ({ outcome: "refused", reason });

function refusalOf(err: unknown): Applied {
	if (err instanceof ManagedError) return refused(`rejected_${err.status}`);
	consoleLog(`Managed relay message not applied: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
	return refused("error");
}

async function applyOne(relay: InboundRelay, message: InboundPayload, now: Date): Promise<Applied> {
	const { currentGrantTier } = await import("@/lib/managed/targets");
	const grant = await currentGrantTier(relay.organisationId, now);
	if (!grant || grant.providerKey !== relay.providerKey) return refused("no_grant");
	const author = { userId: null, name: message.author, providerKey: relay.providerKey, grantId: grant.id };
	const body = message.body;
	try {
		if (message.type === "finding") {
			const [err, input] = parseFindingInput(body);
			if (err || !input) return refused("invalid");
			const { createFinding } = await import("@/lib/managed/findings");
			const { finding } = await createFinding(relay.organisationId, author, { ...input, externalId: input.externalId ?? `relay:${message.id}` });
			return { outcome: "applied", ref: finding.id };
		}
		if (message.type === "action") {
			if (!tierMayPropose(grant.tier)) return refused("tier");
			const [err, input] = parseActionRequest(body);
			if (err || !input) return refused("invalid");
			const { createActionRequest } = await import("@/lib/managed/actions");
			const row = await createActionRequest(relay.organisationId, author, input, now);
			return { outcome: "applied", ref: row.id };
		}
		if (message.type === "playbook_trigger") {
			if (!tierMayRunPlaybooks(grant.tier)) return refused("tier");
			if (typeof body.playbookId !== "string" || !ID.test(body.playbookId)) return refused("invalid");
			const prisma = await db();
			const playbook = await prisma.managedPlaybook.findFirst({ where: { id: body.playbookId, organisationId: relay.organisationId }, select: { template: true } });
			if (!playbook || !(PLAYBOOK_TEMPLATES as readonly string[]).includes(playbook.template)) return refused("not_found");
			const [err, input] = parsePlaybookTrigger(body, playbook.template as PlaybookTemplate);
			if (err || !input) return refused("invalid");
			const { triggerPlaybook } = await import("@/lib/managed/playbooks");
			const row = await triggerPlaybook(relay.organisationId, body.playbookId, author, input, { now });
			return { outcome: "applied", ref: row.id };
		}
		// reply
		if (typeof body.findingId !== "string" || !ID.test(body.findingId)) return refused("invalid");
		const note = cleanText(body.note);
		if (!note || note.length > FINDING_NOTE_MAX) return refused("invalid");
		const { recordFirstResponse } = await import("@/lib/managed/findings");
		const found = await recordFirstResponse(relay.organisationId, body.findingId, note, now);
		return found ? { outcome: "applied", ref: body.findingId } : refused("not_found");
	} catch (err) {
		return refusalOf(err);
	}
}

/** The message id an unverifiable token claims, only to acknowledge it as refused. */
function claimedId(token: unknown): string | null {
	const raw = decodeRelayToken(token, MAX_INBOUND_TOKEN_LENGTH)?.raw as { id?: unknown } | undefined;
	return typeof raw?.id === "string" && ID.test(raw.id) ? raw.id : null;
}

/**
 * Verifies and applies the messages a console response carried, at most
 * MAX_INBOUND_PER_RESPONSE, and returns the acknowledgements for the next
 * batch. With the kill switch set nothing is applied and nothing acknowledged
 * (the console keeps them until they lapse).
 */
export async function applyInbound(relay: InboundRelay, tokens: unknown, now = new Date()): Promise<RelayAck[]> {
	if (relaySwitchedOff() || !Array.isArray(tokens)) return [];
	const prisma = await db();
	const acks: RelayAck[] = [];
	const audit = (action: string, metadata: Record<string, unknown>, outcome: "success" | "denied" = "success") =>
		auditRelay({ userId: null, organisationId: relay.organisationId, providerKey: relay.providerKey }, action, metadata, outcome);
	for (const token of tokens.slice(0, MAX_INBOUND_PER_RESPONSE)) {
		const check = verifyInbound(token, relay.consoleKey, relay.customerId, now);
		if (!check.ok) {
			const id = claimedId(token);
			await audit("managed.relay.inbound.refuse", { reason: check.reason, ...(id ? { messageId: id } : {}) }, "denied");
			// A message that does not verify is never recorded as seen: a real one with that id may still come.
			if (id) acks.push({ id, outcome: "refused", reason: check.reason });
			continue;
		}
		const message = check.payload;
		const seen = await prisma.managedRelayInbound.findUnique({ where: { organisationId_messageId: { organisationId: relay.organisationId, messageId: message.id } } });
		if (seen) {
			acks.push({ id: message.id, outcome: seen.outcome === "applied" ? "applied" : "refused", ...(seen.reason ? { reason: seen.reason } : {}), ...(seen.resultId ? { ref: seen.resultId } : {}) });
			continue;
		}
		// Claimed before it is applied, so it is applied at most once even if this worker dies halfway.
		try {
			await prisma.managedRelayInbound.create({ data: { organisationId: relay.organisationId, messageId: message.id, type: message.type, outcome: "refused", reason: "applying" } });
		} catch {
			continue;
		}
		const result = await applyOne(relay, message, now);
		await prisma.managedRelayInbound.update({
			where: { organisationId_messageId: { organisationId: relay.organisationId, messageId: message.id } },
			data: { outcome: result.outcome, reason: result.outcome === "refused" ? result.reason : null, resultId: result.outcome === "applied" ? result.ref ?? null : null },
		});
		if (result.outcome === "applied") {
			await audit("managed.relay.inbound.apply", { messageId: message.id, type: message.type, resultId: result.ref });
			acks.push({ id: message.id, outcome: "applied", ...(result.ref ? { ref: result.ref } : {}) });
		} else {
			await audit("managed.relay.inbound.refuse", { messageId: message.id, type: message.type, reason: result.reason }, "denied");
			acks.push({ id: message.id, outcome: "refused", reason: result.reason });
		}
	}
	return acks;
}
