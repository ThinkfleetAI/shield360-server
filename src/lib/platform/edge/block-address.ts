import { Prisma } from "@prisma/client";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { isPrivateAddress } from "@/lib/platform/connectors/datasource/http/safe-fetch";
import { isAddressOrCidr, MAX_EDGE_WAF_CIDRS, readStoredEdgeWaf, type EdgeWafSettings } from "@/lib/platform/edge/waf-settings";
// SHIELD: fast delivery — a block made here is checked for again at once on this server.
import { invalidateDelivery } from "@/lib/platform/response-rules/delivery-cache";

// SHIELD: "Block this IP" from a runtime event. Adds one address or network to
// the environment's Edge deny list, which every enrolled Edge instance picks
// up with its next policy read. The list is a rule of the security rule set
// (Security → Application security → Rules), so a block can be reviewed and
// removed there.
//
// Only public addresses, and no network wider than a /16 (IPv4) or /32 (IPv6):
// blocking a private range or a whole provider would take down the
// environment's own load balancers or every customer behind them.

export const MIN_BLOCK_PREFIX = { 4: 16, 6: 32 } as const;

export type BlockAddressError = "invalid" | "private" | "too_wide" | "full";
export type BlockAddressResult = { ok: true; address: string; changed: boolean } | { ok: false; reason: BlockAddressError };

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** The address in a block or unblock body, trimmed, or null. */
export function parseBlockBody(body: unknown): string | null {
	if (!isObject(body) || typeof body.address !== "string") return null;
	const address = body.address.trim();
	return address && address.length <= 64 ? address : null;
}

/** Why an address cannot be blocked from an event, or null when it can. */
export function blockRefusal(address: string): Exclude<BlockAddressError, "full"> | null {
	if (!isAddressOrCidr(address)) return "invalid";
	const [ip, len] = address.split("/");
	if (isPrivateAddress(ip)) return "private";
	const family = ip.includes(":") ? 6 : 4;
	if (len !== undefined && Number(len) < MIN_BLOCK_PREFIX[family]) return "too_wide";
	return null;
}

/** The same address however it is spelt: lower case, a full-length prefix dropped. */
export function canonicalAddress(address: string): string {
	const [ip, len] = address.toLowerCase().split("/");
	const full = ip.includes(":") ? "128" : "32";
	return len === undefined || len === full ? ip : `${ip}/${len}`;
}

/**
 * SHIELD: reads, changes and writes the stored WAF settings under a row lock,
 * so two people changing them at once both land. `change` returns the new
 * settings (the same object: nothing to write), or a refusal.
 */
export async function editEdgeWaf<R extends string>(
	databaseConfigId: string,
	userId: string,
	change: (waf: EdgeWafSettings) => EdgeWafSettings | { refused: R }
): Promise<{ changed: boolean } | { reason: R }> {
	const result = await prisma.$transaction(async (tx) => {
		await tx.edgeSettings.upsert({ where: { databaseConfigId }, create: { databaseConfigId }, update: {} });
		await tx.$queryRaw(Prisma.sql`SELECT 1 FROM edge_settings WHERE database_config_id = ${databaseConfigId} FOR UPDATE`);
		const row = await tx.edgeSettings.findUnique({ where: { databaseConfigId }, select: { waf: true } });
		const waf = readStoredEdgeWaf(row?.waf ?? null);
		const next = change(waf);
		if ("refused" in next) return { reason: next.refused };
		if (next === waf) return { changed: false };
		await tx.edgeSettings.update({
			where: { databaseConfigId },
			data: { waf: next as unknown as Prisma.InputJsonValue, updatedByUserId: userId },
		});
		return { changed: true as const };
	});
	if ("changed" in result && result.changed) invalidateDelivery(databaseConfigId);
	return result;
}

/**
 * The deny list as one edit. SHIELD: security rules engine — the deny list is
 * the rule set's Edge deny list rule now (rules/deny-list.ts), so a block is a
 * new version of the rule set, reviewable on the Rules page.
 */
async function editDenyList(databaseConfigId: string, userId: string, change: (deny: string[]) => string[] | BlockAddressError) {
	const { editRuleSetDenyList } = await import("@/lib/security/rules/deny-list");
	return editRuleSetDenyList<BlockAddressError>(
		databaseConfigId,
		userId,
		(deny) => {
			const next = change(deny);
			if (typeof next === "string") return { refused: next };
			return next.length === deny.length && next.every((a, i) => a === deny[i]) ? deny : next;
		},
		getMessage().SR_DENY_LIST_COMMENT
	);
}

/** Adds an address to the deny list. Already there is success with nothing changed. */
export async function blockEdgeAddress(databaseConfigId: string, userId: string, raw: string): Promise<BlockAddressResult> {
	const refused = blockRefusal(raw);
	if (refused) return { ok: false, reason: refused };
	const address = canonicalAddress(raw);
	// The deny list wins over the allow list at Edge, so an allow-listed
	// address is blocked too.
	const result = await editDenyList(databaseConfigId, userId, (deny) => {
		if (deny.some((a) => canonicalAddress(a) === address)) return deny;
		if (deny.length >= MAX_EDGE_WAF_CIDRS) return "full";
		return [...deny, address];
	});
	return "reason" in result ? { ok: false, reason: result.reason } : { ok: true, address, changed: result.changed };
}

/** Removes an address from the deny list. Not there is success with nothing changed. */
export async function unblockEdgeAddress(databaseConfigId: string, userId: string, raw: string): Promise<BlockAddressResult> {
	if (!isAddressOrCidr(raw)) return { ok: false, reason: "invalid" };
	const address = canonicalAddress(raw);
	const result = await editDenyList(databaseConfigId, userId, (deny) => deny.filter((a) => canonicalAddress(a) !== address));
	return "reason" in result ? { ok: false, reason: result.reason } : { ok: true, address, changed: result.changed };
}

/**
 * Whether the caller may see full client addresses on Edge events: the same
 * people who may block one (collector.manage stands for enroll and policy).
 */
export async function canSeeClientIps(request?: Request): Promise<boolean> {
	try {
		const { allows, currentPrincipal } = await import("@/lib/rbac/permissions");
		const principal = await currentPrincipal(request);
		return !!principal && allows(principal.permissions, "collector.enroll") && allows(principal.permissions, "collector.policy");
	} catch {
		// Not knowing is not permission.
		return false;
	}
}
