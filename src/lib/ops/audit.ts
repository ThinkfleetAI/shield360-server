import type { OpsStaff } from "@/lib/ops/staff";
import { consoleLog } from "@/utils/log";

// SHIELD: operator console — every staff action, and every refused relay
// batch, in this console's own audit log (no organisation: the console's
// customers are not organisations here). Ids and short codes only.

export async function opsAudit(
	actor: OpsStaff | null,
	action: string,
	target: { customerId?: string | null; targetType?: string; targetId?: string },
	metadata: Record<string, unknown> = {},
	outcome: "success" | "denied" | "failed" = "success",
	request?: Request
): Promise<void> {
	try {
		const { writeAuditEvent } = await import("@/lib/audit/record");
		await writeAuditEvent(
			{
				category: "change",
				action,
				outcome,
				targetType: target.targetType ?? "ops_customer",
				targetId: target.targetId ?? target.customerId ?? undefined,
				metadata: { ...(target.customerId ? { customerId: target.customerId } : {}), ...metadata },
			},
			actor ? { actorType: "user", actorId: actor.userId, actorEmail: actor.email } : { actorType: "system" },
			request
		);
	} catch (err) {
		consoleLog(`Operator console audit failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
	}
}
