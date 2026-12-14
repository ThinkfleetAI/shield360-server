import prisma from "@/lib/prisma";
import { pullCrud } from "../pull/crud";
import { parseObject } from "../pull/secrets";
import { ensureInspectionAdaptersRegistered } from "./bootstrap";
import { BuiltinInspectionAdapter } from "./builtin/adapter";
import { getInspectionAdapterFactory } from "./registry";

// Saved inspection connectors: the built-in detector's settings (and, later,
// vendor detectors'), on the shared connector plumbing. A scan uses the saved
// settings of its tenant's project and environment; without one it runs the
// built-in detector with its defaults, as before.

type InspectionType = "builtin-inspection";

const isInspectionType = (type: unknown): type is InspectionType => {
	ensureInspectionAdaptersRegistered();
	return typeof type === "string" && !!getInspectionAdapterFactory(type);
};

export const inspectionConnectors = pullCrud<InspectionType>({
	category: "inspection",
	prefix: "inspection:",
	isType: isInspectionType,
	settingKeys: { "builtin-inspection": ["detectIpAddresses"] },
	secretFields: { "builtin-inspection": [] },
	urlSettings: [],
});

/** What a connector's saved settings mean to its adapter. */
export function adapterSettings(type: string, saved: Record<string, unknown>): Record<string, unknown> {
	if (type === "builtin-inspection") return saved.detectIpAddresses === true ? { enableRules: ["builtin.ipv4"] } : {};
	return saved;
}

/** The saved settings for a type in the tenant's project and environment, if any. */
export async function savedInspectionSettings(tenantId: string, type: string): Promise<Record<string, unknown>> {
	const db = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { projectId: true, environment: true } });
	if (!db?.projectId) return {};
	const row = await prisma.connectorInstance.findFirst({
		where: { projectId: db.projectId, environment: db.environment || "production", category: "inspection", type },
		orderBy: { updatedAt: "desc" },
	});
	return row ? adapterSettings(type, parseObject(row.settings)) : {};
}

/** The Connectors page's test button: the detector must find a known card number and leave plain text alone. */
export async function selfTestInspection(): Promise<{ ok: boolean; message: string }> {
	const card = ["4111", "1111", "1111", "1111"].join(" ");
	const findings = await new BuiltinInspectionAdapter().inspect([
		{ id: "self-test", source: "connectors", field: "test", text: `Plain words, and a test card ${card}.` },
	]);
	const ok = findings.length === 1 && findings[0].entity === "payment_card";
	return {
		ok,
		message: ok ? "Working: it found the test card number and nothing else. Runs in this deployment; no content leaves it." : "The detector did not find the test card number.",
	};
}
