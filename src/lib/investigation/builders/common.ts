// SHIELD: investigation template — what the per-source builders share: the
// detection layer of an alert kind, entities from a record's attributes,
// severities, and the hardening recommendations of each layer. Pure and
// client-safe.

import getMessage from "@/constants/messages";
import { agentAuthorizationHref } from "@/lib/platform/agent-authorization/types";
import { actorInvestigationHref } from "@/lib/security/drill/record-links";
import { vulnerabilitiesHref } from "@/lib/security/vulnerabilities/links";
import { rulesTabHref } from "@/lib/security/rules/view";
import { RASP_RULES_PATH, WAF_RULES_PATH } from "@/lib/security/waf-rasp-links";
import { appSecurityHref } from "@/lib/application-security/shared";
import { ALERT_ON_CALL_PATH, ALERT_ROUTING_PATH, isBlockableAddress } from "../actions";
import type { DetectionLayer, Entity, EntityKind, HardenItem, Severity } from "../template";

/** The layer an alert kind comes from, by its prefix. */
export function layerOfAlertKind(kind: string, source?: "rule" | "event"): DetectionLayer {
	const prefix = kind.split(".")[0] ?? "";
	if (prefix === "rasp" || prefix === "behavior") return kind === "behavior.anomaly" ? "alert_rule" : "rasp";
	if (prefix === "detection") return "detection_rule";
	if (["guard", "ai_security", "prompt_injection", "models"].includes(prefix)) return "sdk";
	if (["collector", "canary", "enforcement", "openshell"].includes(prefix)) return "collector";
	if (["edge", "gateway"].includes(prefix)) return "edge";
	if (["known_cve", "virtual_patch", "code_security"].includes(prefix)) return "vulnerability";
	if (["agent_authorization", "agent_blueprint", "mcp_server"].includes(prefix)) return "agent_authorization";
	if (prefix === "managed") return "provider";
	if (prefix === "analyst") return "analyst";
	if (source === "rule") return "alert_rule";
	return "platform";
}

/** An alert's three severities onto the template's five. */
export function severityOfAlert(severity: string): Severity {
	if (severity === "critical") return "critical";
	if (severity === "warning") return "medium";
	return "info";
}

/** Case, finding and analyst severities (low / medium / high / critical / info). */
export function severityOf(raw: string | null | undefined): Severity {
	return raw === "critical" || raw === "high" || raw === "medium" || raw === "low" || raw === "info" ? raw : "medium";
}

// Attribute keys records use, onto what they name. Keys are compared lower case, without separators.
const ENTITY_KEYS: Record<string, EntityKind> = {
	app: "app",
	application: "app",
	servicename: "service",
	service: "service",
	host: "host",
	hostname: "host",
	machine: "host",
	device: "device",
	deviceid: "device",
	ip: "ip",
	clientip: "ip",
	client: "ip",
	address: "ip",
	sourceip: "ip",
	network: "network",
	clientnetwork: "network",
	user: "user",
	person: "user",
	actor: "user",
	agent: "agent",
	agentid: "agent",
	agentkey: "agent",
	route: "route",
	path: "route",
	package: "package",
	cve: "cve",
	advisory: "cve",
	tool: "tool",
	server: "tool",
};

const normalKey = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, "");

/** The entity a dimension or attribute names, or null. */
export function entityKindOf(key: string): EntityKind | null {
	return ENTITY_KEYS[normalKey(key)] ?? null;
}

/** Where the entity opens, when Shield360 has a page for it. */
export function entityHref(kind: EntityKind, value: string): string | null {
	if (kind === "ip") return isBlockableAddress(value) ? actorInvestigationHref("ip", value) : null;
	if (kind === "network") return actorInvestigationHref("network", value);
	if (kind === "agent") return actorInvestigationHref("agent", value);
	if (kind === "app" || kind === "service") return appSecurityHref(value);
	return null;
}

/** Entities in a record's attributes (strings only, no secrets: the records keep none). */
export function entitiesFromAttributes(attributes: Record<string, unknown> | null | undefined): Entity[] {
	const out: Entity[] = [];
	if (!attributes) return out;
	const subjectType = typeof attributes.subjectType === "string" ? attributes.subjectType : "";
	for (const [key, raw] of Object.entries(attributes)) {
		if (typeof raw !== "string" || !raw.trim()) continue;
		const kind = key === "subject" ? entityKindOf(subjectType) : entityKindOf(key);
		if (!kind) continue;
		out.push({ kind, value: raw, href: entityHref(kind, raw) });
	}
	return out;
}

/** The first entity of a kind. */
export const firstOf = (entities: Entity[], kind: EntityKind) => entities.find((e) => e.kind === kind)?.value ?? null;

/** Longer-term recommendations for each layer, each with the page that does it. */
export function hardenFor(layer: DetectionLayer, context: { app?: string | null; agentId?: string | null } = {}): HardenItem[] {
	const m = getMessage();
	const H = m.INVT_HARDEN;
	switch (layer) {
		case "rasp":
			return [
				{ text: H.raspBlock, href: context.app ? `${RASP_RULES_PATH}&app=${encodeURIComponent(context.app)}` : RASP_RULES_PATH },
				{ text: H.patchDependencies, href: vulnerabilitiesHref("dependencies") },
				{ text: H.edgeInFront, href: WAF_RULES_PATH },
			];
		case "edge":
			return [
				{ text: H.edgeRules, href: WAF_RULES_PATH },
				{ text: H.raspBehind, href: RASP_RULES_PATH },
			];
		case "sdk":
			return [
				{ text: H.aiGuards, href: context.app ? appSecurityHref(context.app) : rulesTabHref("policy") },
				{ text: H.leastPrivilegeTools, href: agentAuthorizationHref() },
			];
		case "collector":
			return [
				{ text: H.collectorCoverage, href: "/visibility/coverage" },
				{ text: H.collectorRules, href: rulesTabHref("detection") },
			];
		case "detection_rule":
			return [
				{ text: H.detectionContain, href: rulesTabHref("detection") },
				{ text: H.routeAlerts, href: ALERT_ROUTING_PATH },
			];
		case "agent_authorization":
			return [
				{ text: H.agentReview, href: agentAuthorizationHref(context.agentId ?? undefined) },
				{ text: H.leastPrivilegeTools, href: agentAuthorizationHref() },
			];
		case "vulnerability":
			return [
				{ text: H.patchDependencies, href: vulnerabilitiesHref("dependencies") },
				{ text: H.virtualPatch, href: vulnerabilitiesHref("dependencies") },
			];
		case "alert_rule":
		case "platform":
			return [
				{ text: H.routeAlerts, href: ALERT_ROUTING_PATH },
				{ text: H.onCall, href: ALERT_ON_CALL_PATH },
			];
		case "provider":
			return [{ text: H.providerPlaybooks, href: "/settings/managed-service" }];
		case "analyst":
			return [{ text: H.detectionContain, href: rulesTabHref("detection") }];
		default:
			return [{ text: H.routeAlerts, href: ALERT_ROUTING_PATH }];
	}
}
