import { syncIdentityConnector } from "@/lib/platform/identity/sync";
import { syncSpendConnector } from "@/lib/platform/spend/sync";
import { identityConnectors } from "../identity/crud";
import { isIdentityConnectorType } from "../identity/descriptors";
import { inspectionConnectors, selfTestInspection } from "../inspection/connectors";
import { spendConnectors } from "../spend/crud";
import { isSpendConnectorType } from "../spend/descriptors";
import { registerSyncer, syncNow } from "./schedule";
// SHIELD: cost per end customer — the builder's Base316 (customers, revenue, usage push).
import { billingConnectors } from "../billing/crud";
import { isBillingConnectorType } from "../billing/descriptors";
import { syncBase316Connector } from "@/lib/platform/end-customers/base316/sync";
// SHIELD: org-wide email scanning.
import { syncEmailSecurityConnector } from "@/lib/platform/email-security/sync";
import { emailSecurityConnectors } from "../email-security/crud";
import { isEmailSecurityConnectorType } from "../email-security/descriptors";

// Every scheduled connector family, for the Connectors routes and the
// scheduler. Adding a family: its crud, its type check, and its syncer.

type Family = {
	category: string;
	crud: Pick<typeof identityConnectors, "isId" | "create" | "update" | "remove"> & {
		find: (id: string) => Promise<Parameters<typeof syncNow>[0]>;
	};
	isType: (type: unknown) => boolean;
	/** A test other than a sync, for connectors with nothing to sync. */
	test?: () => Promise<{ ok: boolean; message: string }>;
};

export const PULL_FAMILIES: Family[] = [
	{ category: "identity", crud: identityConnectors, isType: isIdentityConnectorType },
	{ category: "spend", crud: spendConnectors, isType: isSpendConnectorType },
	{ category: "inspection", crud: inspectionConnectors, isType: (type) => type === "builtin-inspection", test: selfTestInspection },
	{ category: "billing", crud: billingConnectors, isType: isBillingConnectorType },
	{ category: "email_security", crud: emailSecurityConnectors, isType: isEmailSecurityConnectorType },
];

registerSyncer("identity", syncIdentityConnector);
registerSyncer("spend", syncSpendConnector);
registerSyncer("billing", (row) => syncBase316Connector(row));
registerSyncer("email_security", syncEmailSecurityConnector);
// SHIELD: cloud metrics — CloudWatch, Azure Monitor and Cloud Monitoring pulls. Not a
// PULL_FAMILIES entry: connections are managed only from Engineering (/api/telemetry/cloud).
registerSyncer("cloud-metrics", async (row) => (await import("@/lib/platform/cloud-metrics/pull")).pullCloudMetrics(row));

export const familyFor = (category: unknown, type: unknown) =>
	PULL_FAMILIES.find((f) => f.category === category || f.isType(type));

export const familyForId = (id: unknown) => PULL_FAMILIES.find((f) => f.crud.isId(id));

/** The Connectors page's test button for a scheduled connector: a real sync, reported. */
export async function testPullConnector(family: Family, id: string) {
	const row = await family.crud.find(id);
	const started = Date.now();
	if (family.test) return { ...(await family.test()), latencyMs: Date.now() - started };
	const outcome = await syncNow(row, family.category);
	return { ok: outcome.ok, message: outcome.message, latencyMs: Date.now() - started };
}
