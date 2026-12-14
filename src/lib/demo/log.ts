import { consoleLog } from "@/utils/log";

// SHIELD: demo — the audit log is kept free of visitors' actions (lib/audit/
// record.ts), so a refused attempt to change or escape the demo leaves its
// trail here, in the server log, instead. Only the action and a reason:
// no request body, headers, email or address.

export function logDemoRefusal(action: string, reason: string): void {
	consoleLog("Demo refused", { action: action.slice(0, 200), reason });
}
