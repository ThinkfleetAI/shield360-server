/**
 * Scanner route protection and audit.
 *
 *   read                    scanner.read    scanner connectors, jobs and findings
 *   create, scan, install   scanner.manage  run scans, install or upgrade the scanner
 *
 * A monitoring provider's staff hold neither (PROVIDER_PERMISSIONS).
 * Library callers (Rex chat tools) use requireScannerAccess because they do
 * not go through HTTP wrappers.
 */
import { requireActionAccess, withActionAccess } from "@/lib/access/action-access";
import { withAudit } from "@/lib/audit/route";

export type ScannerAction = "read" | "create" | "scan" | "install";

export const SCANNER_ACCESS_KEYS: Record<ScannerAction, string> = {
	read: "scanner.read",
	create: "scanner.manage",
	scan: "scanner.manage",
	install: "scanner.manage",
};

type RouteHandler = (request: any, context: any) => Promise<Response> | Response;

export function withScannerAccess<THandler>(action: ScannerAction, handler: THandler): THandler {
	// SHIELD: licensing — an unlicensed self-hosted deployment refuses changes (never reads).
	return withActionAccess(SCANNER_ACCESS_KEYS[action], action, handler);
}

/** Records every change a scanner route makes (never the request body, so never a token). */
export function withScannerAudit<THandler>(handler: THandler): THandler {
	return withAudit(handler as unknown as RouteHandler) as unknown as THandler;
}

export async function requireScannerAccess(action: ScannerAction): Promise<void> {
	await requireActionAccess(SCANNER_ACCESS_KEYS[action]);
}
