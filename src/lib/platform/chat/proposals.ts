// SHIELD: security — Rex proposes, a person confirms.
//
// A Rex tool that changes something (rules, alerts, alert destinations and
// their webhooks, contexts, prompts, vault secrets, custom models, memories)
// never acts when the model calls it. It returns a PROPOSAL: the exact tool
// and parameters, signed by the server. The chat shows it as a card with what
// will change, and only a person's click on Confirm carries it out, through
// /api/chat/proposals, which checks that person's own permission for the
// change before running it.
//
// So text an outsider planted in spans, logs or memories can at most make Rex
// propose something; it cannot change anything.
//
// A proposal token is:
//   - signed (HMAC-SHA256 with a key derived from the server secret), so its
//     tool and parameters cannot be altered;
//   - bound to the user who was chatting and to the conversation;
//   - carrying a hash of the parameters, checked again on confirm;
//   - valid for PROPOSAL_TTL_MS only;
//   - single use: its nonce is spent on the first confirm (fail closed when
//     the store cannot be reached).
// Read-only tools are not touched and still run directly.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";

export const PROPOSAL_TTL_MS = 10 * 60 * 1000;
const PURPOSE = "shield360-rex-proposals-v1";
const MAX_TOKEN = 32 * 1024;

/** Rex tools that change something: each is proposed, never run by the model. */
export const REX_CHANGE_TOOLS: ReadonlySet<string> = new Set([
	"create_rule",
	"update_rule",
	"delete_rule",
	"link_entity_to_rule",
	"unlink_entity_from_rule",
	"create_alert",
	"update_alert",
	"delete_alert",
	"test_alert",
	"create_alert_destination",
	"update_alert_destination",
	"delete_alert_destination",
	"test_alert_destination",
	"create_context",
	"update_context",
	"delete_context",
	"create_prompt",
	"update_prompt_version",
	"delete_prompt",
	"create_vault_secret",
	"update_vault_secret",
	"delete_vault_secret",
	"create_custom_model",
	"update_custom_model",
	"delete_custom_model",
	"add_memory",
	"update_memory",
	"delete_memory",
]);

export type ProposalContext = {
	userId: string;
	conversationId: string;
	databaseConfigId: string;
	environment?: string;
};

export type ProposalPayload = ProposalContext & {
	nonce: string;
	tool: string;
	params: Record<string, unknown>;
	paramsHash: string;
	expiresAt: Date;
};

export type ProposalFailure = "unavailable" | "malformed" | "signature" | "tampered" | "expired";

export function proposalKey(env: Record<string, string | undefined> = process.env): Buffer | null {
	const secret = env.SHIELD360_REX_PROPOSAL_SECRET || env.NEXTAUTH_SECRET || env.SHIELD360_VAULT_ENCRYPTION_KEY;
	if (!secret) return null;
	return createHash("sha256").update(`${PURPOSE}:${secret}`).digest();
}

/** JSON with object keys sorted at every level, so equal parameters hash equally. */
function stable(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
	if (value && typeof value === "object") {
		const entries = Object.keys(value as Record<string, unknown>)
			.sort()
			.filter((k) => (value as Record<string, unknown>)[k] !== undefined)
			.map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`);
		return `{${entries.join(",")}}`;
	}
	return JSON.stringify(value ?? null);
}

export function paramsHash(tool: string, params: unknown): string {
	return createHash("sha256").update(`${tool}\u0000${stable(params)}`).digest("hex");
}

const b64url = (buf: Buffer) => buf.toString("base64url");

export function signProposal(payload: ProposalPayload, key: Buffer): string {
	const body = b64url(
		Buffer.from(
			JSON.stringify({
				n: payload.nonce,
				t: payload.tool,
				p: payload.params,
				h: payload.paramsHash,
				u: payload.userId,
				c: payload.conversationId,
				d: payload.databaseConfigId,
				e: payload.environment ?? null,
				x: Math.floor(payload.expiresAt.getTime() / 1000),
			})
		)
	);
	const signed = `rp1.${body}`;
	return `${signed}.${b64url(createHmac("sha256", key).update(signed).digest())}`;
}

/** A new proposal for a change tool call, or null when no key is configured (the change is then refused). */
export function createProposal(
	tool: string,
	params: Record<string, unknown>,
	context: ProposalContext,
	now = new Date(),
	key: Buffer | null = proposalKey()
): { token: string; payload: ProposalPayload } | null {
	if (!key) return null;
	const payload: ProposalPayload = {
		...context,
		nonce: b64url(randomBytes(18)),
		tool,
		params: params ?? {},
		paramsHash: paramsHash(tool, params ?? {}),
		expiresAt: new Date(now.getTime() + PROPOSAL_TTL_MS),
	};
	return { token: signProposal(payload, key), payload };
}

/** The payload of a well-signed, untampered, unexpired proposal, or why it is not one. */
export function verifyProposal(token: unknown, key: Buffer | null, now = new Date()): [ProposalFailure | null, ProposalPayload | null] {
	if (!key) return ["unavailable", null];
	if (typeof token !== "string" || token.length > MAX_TOKEN) return ["malformed", null];
	const parts = token.split(".");
	if (parts.length !== 3 || parts[0] !== "rp1" || !/^[A-Za-z0-9_-]+$/.test(parts[1]) || !/^[A-Za-z0-9_-]+$/.test(parts[2])) {
		return ["malformed", null];
	}
	const expected = createHmac("sha256", key).update(`rp1.${parts[1]}`).digest();
	const given = Buffer.from(parts[2], "base64url");
	if (given.length !== expected.length || !timingSafeEqual(given, expected)) return ["signature", null];
	let raw: Record<string, unknown>;
	try {
		raw = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
	} catch {
		return ["malformed", null];
	}
	const { n, t, p, h, u, c, d, e, x } = raw || {};
	if (
		typeof n !== "string" ||
		!/^[A-Za-z0-9_-]{16,64}$/.test(n) ||
		typeof t !== "string" ||
		!REX_CHANGE_TOOLS.has(t) ||
		!p ||
		typeof p !== "object" ||
		Array.isArray(p) ||
		typeof h !== "string" ||
		typeof u !== "string" ||
		!u ||
		typeof c !== "string" ||
		typeof d !== "string" ||
		(e !== null && typeof e !== "string") ||
		typeof x !== "number" ||
		!Number.isInteger(x)
	) {
		return ["malformed", null];
	}
	if (paramsHash(t, p) !== h) return ["tampered", null];
	const expiresAt = new Date(x * 1000);
	if (expiresAt <= now) return ["expired", null];
	return [
		null,
		{
			nonce: n,
			tool: t,
			params: p as Record<string, unknown>,
			paramsHash: h,
			userId: u,
			conversationId: c,
			databaseConfigId: d,
			environment: (e as string | null) ?? undefined,
			expiresAt,
		},
	];
}

/** Spends a proposal's nonce. True the first time only; false on reuse or when the store cannot be reached. */
export async function spendProposal(nonce: string): Promise<boolean> {
	try {
		const { getLimiter } = await import("@/lib/ratelimit/limiter");
		const res = await getLimiter().consume(`rex-proposal:${nonce}`, 1, PROPOSAL_TTL_MS + 60_000);
		return res.allowed;
	} catch {
		return false;
	}
}

/** What a proposal card shows: the parameters, secrets masked, long values shortened. */
export function describeParams(params: Record<string, unknown>): Array<{ name: string; value: string }> {
	return Object.keys(params)
		.sort()
		.map((name) => {
			const raw = params[name];
			const secret = /secret|password|token|value|api_?key|credential/i.test(name) && typeof raw === "string";
			let value = secret ? "••••••" : typeof raw === "string" ? raw : JSON.stringify(raw);
			if (value === undefined) value = "";
			if (value.length > 500) value = `${value.slice(0, 500)}…`;
			return { name, value };
		});
}

type ToolLike = { execute?: (input: any, options?: any) => unknown; description?: string };

/**
 * The tools as the model gets them: every change tool returns a proposal
 * instead of acting. With no signing key, a change tool refuses.
 */
export function proposeInsteadOfChanging<T extends Record<string, unknown>>(tools: T, context: ProposalContext): T {
	const out: Record<string, unknown> = { ...tools };
	for (const name of Object.keys(tools)) {
		if (!REX_CHANGE_TOOLS.has(name)) continue;
		const original = tools[name] as ToolLike;
		out[name] = {
			...original,
			description: `${original.description ?? ""} This proposes the change; nothing changes until a person confirms it in the chat.`.trim(),
			execute: async (params: Record<string, unknown>) => {
				const created = createProposal(name, params ?? {}, context);
				if (!created) {
					return { success: false, error: "Changes from Rex are not available on this deployment (no signing key)." };
				}
				return {
					success: true,
					proposed: true,
					proposal: { token: created.token, tool: name, expiresAt: created.payload.expiresAt.toISOString() },
					message: `Proposed ${name.replace(/_/g, " ")}: waiting for a person to confirm`,
					details: "Nothing has changed yet. The person you are helping will see this proposal with Confirm and Cancel buttons.",
				};
			},
		};
	}
	return out as T;
}

/** The fenced block a chat message carries for one proposal (rendered as a card). */
export function proposalBlock(token: string): string {
	return `\n\n\`\`\`rex-proposal\n${token}\n\`\`\`\n`;
}

/** Removes any proposal block from text the model wrote: only the server adds them. */
export function stripProposalBlocks(text: string): string {
	return text.replace(/```rex-proposal[\s\S]*?(```|$)/g, "");
}
