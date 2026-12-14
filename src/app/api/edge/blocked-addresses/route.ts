import getMessage from "@/constants/messages";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { blockEdgeAddress, parseBlockBody, unblockEdgeAddress, type BlockAddressError } from "@/lib/platform/edge/block-address";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/edge/blocked-addresses { address } and
// DELETE /api/edge/blocked-addresses?address= — "Block this
// IP" from a runtime event, and its undo. Adds to or removes from the current
// environment's Edge deny list; enrolled Edge instances apply it with their
// next policy read. Needs the same permission as the firewall settings, and
// each block or unblock is audited with the address.

const NO_STORE = { "Cache-Control": "private, no-store" };

function refusal(reason: BlockAddressError) {
	const m = getMessage();
	const status = reason === "full" ? 409 : 400;
	return Response.json({ err: m.EDGE_BLOCK_REFUSED[reason], reason }, { status, headers: NO_STORE });
}

function handle(action: "block" | "unblock") {
	return async (request: Request) => {
		const m = getMessage();
		const [denied, session] = await requireCollectorSession();
		if (denied) return denied;
		let body: unknown;
		if (action === "unblock") {
			body = { address: new URL(request.url).searchParams.get("address") };
		} else {
			try {
				body = await request.json();
			} catch {
				return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
			}
		}
		const address = parseBlockBody(body);
		if (!address) return refusal("invalid");
		const edit = action === "block" ? blockEdgeAddress : unblockEdgeAddress;
		const result = await edit(session.databaseConfigId, session.userId, address);
		if (!result.ok) return refusal(result.reason);
		await recordAuditEvent({
			action: `edge.address.${action}`,
			targetType: "ip_address",
			targetId: result.address,
			metadata: { changed: result.changed, tenantId: session.databaseConfigId },
		}).catch(() => undefined);
		return Response.json({ address: result.address, changed: result.changed }, { headers: NO_STORE });
	};
}

export const POST = withAudit(withCurrentOrganisationPermission("collector.manage", handle("block")));
export const DELETE = withAudit(withCurrentOrganisationPermission("collector.manage", handle("unblock")));
