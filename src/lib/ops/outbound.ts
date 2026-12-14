import { randomUUID } from "node:crypto";
import { cleanText, parseActionRequest, parsePlaybookTrigger, PLAYBOOK_TEMPLATES, type PlaybookTemplate } from "@/lib/managed/actions-policy";
import { FINDING_NOTE_MAX, parseFindingInput } from "@/lib/managed/policy";
import { INBOUND_TTL_MS, INBOUND_TYPES, RELAY_VERSION, signRelayToken, type InboundPayload, type InboundType } from "@/lib/managed/relay/protocol";
import { isManagedTier, tierMayPropose, tierMayRunPlaybooks } from "@/lib/managed/tiers";
import { OpsError } from "@/lib/ops/customers";
import { ensureConsoleKey } from "@/lib/ops/keys";
import type { OpsStaff } from "@/lib/ops/staff";

// SHIELD: operator console — what staff send back to a customer: a new
// managed finding, a proposed action (Guard, Guard+), a trigger of a playbook
// the customer pre-approved (Guard+), or a reply on one of the customer's
// findings. Checked here with the same parsers the customer's install uses,
// so staff see a mistake at once, then signed with the console key and queued
// for the customer's relay to collect on its next post (no inbound port).
// The customer's install checks all of it again, against its own grant and
// tier as they are then, and applies it through its own managed code.

const db = async () => (await import("@/lib/prisma")).default;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The body as the customer's parser will read it, or the refusal. Pure. */
export function outboundBody(type: InboundType, raw: unknown, context: { tier: string | null; playbooks: Record<string, unknown>[] }): { ok: true; body: Record<string, unknown> } | { ok: false; code: string } {
	if (!isObject(raw)) return { ok: false, code: "malformed" };
	const tier = isManagedTier(context.tier) ? context.tier : null;
	if (type === "finding") {
		const [err, input] = parseFindingInput(raw);
		if (err || !input) return { ok: false, code: "invalid" };
		return { ok: true, body: { ...input } };
	}
	if (type === "action") {
		if (!tier || !tierMayPropose(tier)) return { ok: false, code: "tier" };
		const [err, input] = parseActionRequest(raw);
		if (err || !input) return { ok: false, code: "invalid" };
		const { kind, ...params } = input.params;
		return { ok: true, body: { findingId: input.findingId, kind, params, reason: input.reason, impact: input.impact, databaseConfigId: input.databaseConfigId, durationMinutes: input.durationMinutes } };
	}
	if (type === "playbook_trigger") {
		if (!tier || !tierMayRunPlaybooks(tier)) return { ok: false, code: "tier" };
		if (typeof raw.playbookId !== "string" || !ID.test(raw.playbookId)) return { ok: false, code: "invalid" };
		const playbook = context.playbooks.find((p) => p.id === raw.playbookId && p.active !== false);
		if (!playbook || !(PLAYBOOK_TEMPLATES as readonly string[]).includes(playbook.template as string)) return { ok: false, code: "playbook" };
		const [err, input] = parsePlaybookTrigger(raw, playbook.template as PlaybookTemplate);
		if (err || !input) return { ok: false, code: "invalid" };
		const { kind: _kind, ...params } = input.params;
		return { ok: true, body: { playbookId: raw.playbookId, params, reason: input.reason, findingId: input.findingId, durationMinutes: input.durationMinutes } };
	}
	if (typeof raw.findingId !== "string" || !ID.test(raw.findingId)) return { ok: false, code: "invalid" };
	const note = cleanText(raw.note);
	if (!note || note.length > FINDING_NOTE_MAX) return { ok: false, code: "invalid" };
	return { ok: true, body: { findingId: raw.findingId, note } };
}

export const isInboundType = (value: unknown): value is InboundType => typeof value === "string" && (INBOUND_TYPES as readonly string[]).includes(value);

export async function createOutbound(staff: OpsStaff, customerId: string, type: InboundType, raw: unknown, now = new Date()) {
	const prisma = await db();
	const customer = await prisma.opsCustomer.findUnique({ where: { id: customerId }, select: { id: true, status: true, tier: true, keyPinnedAt: true, snapshot: true } });
	if (!customer) throw new OpsError("not_found", 404);
	if (customer.status !== "active") throw new OpsError("disabled", 409);
	if (!customer.keyPinnedAt) throw new OpsError("not_enrolled", 409);
	const snapshot = isObject(customer.snapshot) ? customer.snapshot : {};
	const playbooks = Array.isArray(snapshot.playbooks) ? (snapshot.playbooks as Record<string, unknown>[]) : [];
	const checked = outboundBody(type, raw, { tier: customer.tier, playbooks });
	if (!checked.ok) throw new OpsError(checked.code, 400);
	const key = await ensureConsoleKey();
	const id = randomUUID().replace(/-/g, "");
	const expiresAt = new Date(now.getTime() + INBOUND_TTL_MS);
	const payload: InboundPayload = { v: RELAY_VERSION, kind: "inbound", customerId: customer.id, id, type, issuedAt: now.toISOString(), expiresAt: expiresAt.toISOString(), author: staff.name.slice(0, 200), body: checked.body };
	const token = signRelayToken(payload, key.privateKey);
	await prisma.opsOutbound.create({ data: { id, customerId: customer.id, type, token, expiresAt, createdByUserId: staff.userId, createdByName: staff.name.slice(0, 200) } });
	return { id, type, expiresAt: expiresAt.toISOString(), body: checked.body };
}
