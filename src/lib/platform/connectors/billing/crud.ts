import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { recordAuditEvent } from "@/lib/audit/route";
import { isBase316SecretKey } from "@/lib/platform/end-customers/base316/client";
import { isPushUnit } from "@/lib/platform/end-customers/shared";
import { pullCrud, type PullRow } from "../pull/crud";
import { parseObject } from "../pull/secrets";
import {
	BILLING_CONNECTOR_PREFIX,
	BILLING_SECRET_FIELDS,
	BILLING_SETTING_KEYS,
	METER_EVENT,
	VALUE_PROPERTY,
	isBillingConnectorType,
	type BillingConnectorType,
} from "./descriptors";

// SHIELD: cost per end customer — billing connectors on the shared
// scheduled-connector plumbing. The secret key is encrypted onto the
// connector (or read from a Vault entry) and never returned or logged.
// Creating, changing and removing one is audited with the setting names and
// whether the key changed — never the key.

const base = pullCrud<BillingConnectorType>({
	category: "billing",
	prefix: BILLING_CONNECTOR_PREFIX,
	isType: isBillingConnectorType,
	settingKeys: BILLING_SETTING_KEYS,
	secretFields: BILLING_SECRET_FIELDS,
	urlSettings: [],
	defaults: { syncHours: "1", pushUsage: false, unit: "tokens", valueProperty: "value" },
	validate(_type, s) {
		const m = getMessage();
		if (s.unit !== undefined && !isPushUnit(s.unit)) return m.BASE316_CONNECTOR_INVALID_UNIT;
		if (s.valueProperty && !VALUE_PROPERTY.test(String(s.valueProperty))) return m.BASE316_CONNECTOR_INVALID_VALUE;
		if (s.meterEvent && !METER_EVENT.test(String(s.meterEvent))) return m.BASE316_CONNECTOR_INVALID_METER;
		if (s.pushUsage !== undefined && typeof s.pushUsage !== "boolean") return m.BASE316_CONNECTOR_INVALID_PUSH;
		if (s.pushUsage === true && !String(s.meterEvent || "").trim()) return m.BASE316_CONNECTOR_METER_REQUIRED;
		return null;
	},
	validateSecret(_type, field, value) {
		if (field === "secretKey" && !isBase316SecretKey(value)) return getMessage().BASE316_CONNECTOR_INVALID_KEY;
		return null;
	},
	async onDelete(row: PullRow) {
		// The synced customers go; the push log stays as the record of what was sent.
		await prisma.endCustomer.deleteMany({ where: { connectorId: row.id } });
	},
});

const AUDITED = ["pushUsage", "meterEvent", "valueProperty", "unit", "syncHours", "secretKeyVaultKey"];

function auditedSettings(settings: unknown): Record<string, unknown> {
	const s = parseObject(settings);
	const out: Record<string, unknown> = {};
	for (const key of AUDITED) if (s[key] !== undefined && key !== "secretKeyVaultKey") out[key] = s[key];
	return out;
}

async function audit(action: string, id: string, metadata: Record<string, unknown>) {
	await recordAuditEvent({ action, targetType: "connector", targetId: id, metadata: { type: "base316_billing", ...metadata } }).catch(() => undefined);
}

export const billingConnectors = {
	...base,
	async create(input: Record<string, unknown>) {
		const created = await base.create(input);
		const settings = auditedSettings(created.settings);
		await audit("connectors.billing.create", created.id, { ...settings, keySet: true });
		if (settings.pushUsage === true) await audit("connectors.billing.usage_push.enable", created.id, settings);
		return created;
	},
	async update(id: string, input: Record<string, unknown>) {
		const before = await base.find(id);
		const beforeSettings = parseObject(before.settings);
		const updated = await base.update(id, input);
		const afterSettings = parseObject(updated.settings);
		const changed = AUDITED.filter((key) => JSON.stringify(beforeSettings[key]) !== JSON.stringify(afterSettings[key]));
		const keyChanged = Object.keys(parseObject(input.credentials)).some((k) => k === "secretKey");
		await audit("connectors.billing.update", updated.id, { changed: changed.join(","), keyChanged, ...auditedSettings(afterSettings) });
		if (beforeSettings.pushUsage !== true && afterSettings.pushUsage === true) await audit("connectors.billing.usage_push.enable", updated.id, auditedSettings(afterSettings));
		if (beforeSettings.pushUsage === true && afterSettings.pushUsage !== true) await audit("connectors.billing.usage_push.disable", updated.id, {});
		return updated;
	},
	async remove(id: string) {
		const result = await base.remove(id);
		await audit("connectors.billing.delete", id.startsWith(BILLING_CONNECTOR_PREFIX) ? id : `${BILLING_CONNECTOR_PREFIX}${id}`, {});
		return result;
	},
};
