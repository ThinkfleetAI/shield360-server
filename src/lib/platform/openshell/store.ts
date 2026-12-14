import prisma from "@/lib/prisma";
import { effectiveEnforcementPolicy } from "@/lib/platform/collector/enforcement-store";
import { ORGANISATION_SCOPE } from "@/lib/platform/collector/enforcement-versions";
import { getAiEndpoints } from "@/lib/platform/collector/ai-endpoints-store";
import { getApprovedModelsPolicy } from "@/lib/platform/governance/approved-models-policy";
import { listPolicies } from "@/lib/platform/sequence-policies/store";
import { getChangeControl } from "@/lib/platform/change-control/settings";
import { configHash } from "@/lib/platform/change-control/hash";
import { type BundlePayload, type BundleSource, BUNDLE_KIND, BUNDLE_VERSION, policyHashOf } from "@/lib/platform/openshell/bundle";
import { type OpenShellTranslation, translateToOpenShell } from "@/lib/platform/openshell/translate";
import {
	type DeliveryReport,
	type DeliveryState,
	type OpenShellTarget,
	type SandboxResult,
	storedOpenShellTarget,
} from "@/lib/platform/openshell/target";

// SHIELD: OpenShell enforcement — the stored side: an environment's delivery
// target, what its policy translates to (from the enforcement policy as
// applied, so a change waiting for approval is never delivered), and the
// deliveries its collectors report.

export async function getOpenShellTarget(databaseConfigId: string): Promise<OpenShellTarget & { updatedAt: Date | null }> {
	const row = await prisma.openShellTarget.findUnique({ where: { databaseConfigId } });
	return { ...storedOpenShellTarget(row), updatedAt: row?.updatedAt ?? null };
}

export async function saveOpenShellTarget(databaseConfigId: string, target: OpenShellTarget, userId: string): Promise<void> {
	const data = { enabled: target.enabled, delivery: target.delivery, sandboxes: target.sandboxes, gateway: target.gateway, updatedByUserId: userId };
	await prisma.openShellTarget.upsert({ where: { databaseConfigId }, create: { databaseConfigId, ...data }, update: data });
}

/** The newest recorded version of a scope, or null before its first recorded change. */
async function newestVersion(organisationId: string, scopeKey: string): Promise<number | null> {
	const row = await prisma.enforcementPolicyVersion.findFirst({ where: { organisationId, scopeKey }, orderBy: { version: "desc" }, select: { version: true } });
	return row?.version ?? null;
}

export type EnvironmentTranslation = { translation: OpenShellTranslation; source: BundleSource; policyHash: string };

/**
 * What an environment's policy translates to now. Reads the enforcement
 * policy as applied — the organisation's with this environment's overrides —
 * and the lists beside it, so what is previewed is what is delivered.
 */
export async function translateEnvironment(databaseConfigId: string): Promise<EnvironmentTranslation> {
	const enforcement = await effectiveEnforcementPolicy(databaseConfigId);
	const organisationId = enforcement.organisationId;
	const [approved, endpoints, sequences, targets, organisationVersion, environmentVersion, control] = await Promise.all([
		getApprovedModelsPolicy(databaseConfigId),
		getAiEndpoints(databaseConfigId),
		listPolicies(databaseConfigId),
		organisationId ? prisma.enforcementTarget.count({ where: { organisationId } }) : Promise.resolve(0),
		organisationId ? newestVersion(organisationId, ORGANISATION_SCOPE) : Promise.resolve(null),
		organisationId ? newestVersion(organisationId, databaseConfigId) : Promise.resolve(null),
		organisationId ? getChangeControl(organisationId) : Promise.resolve(null),
	]);
	const translation = translateToOpenShell({
		settings: enforcement.settings,
		approvedModels: approved,
		aiEndpoints: endpoints,
		sequencePolicies: sequences.map((p) => ({ key: p.key, name: p.name, enabled: p.enabled, mode: p.mode })),
		targets,
	});
	return {
		translation,
		policyHash: policyHashOf(translation.yaml),
		source: {
			organisationVersion,
			environmentVersion,
			settingsHash: configHash(enforcement.settings),
			requireApproval: !!control?.requireApproval,
		},
	};
}

/** The payload a collector of this environment is sent, before signing. */
export function bundlePayload(databaseConfigId: string, target: OpenShellTarget, env: EnvironmentTranslation, now = new Date()): BundlePayload {
	return {
		kind: BUNDLE_KIND,
		v: BUNDLE_VERSION,
		databaseConfigId,
		issuedAt: now.toISOString(),
		translatorVersion: env.translation.translatorVersion,
		policyHash: env.policyHash,
		policyYaml: env.translation.yaml,
		delivery: { mode: target.delivery, sandboxes: target.sandboxes, gateway: target.gateway },
		source: env.source,
		report: env.translation.summary,
	};
}

export type DeliveryView = {
	deviceId: string;
	hostname: string;
	gateway: string;
	mode: string;
	state: string;
	policyHash: string;
	translatorVersion: string;
	organisationVersion: number | null;
	environmentVersion: number | null;
	sandboxes: SandboxResult[];
	error: string;
	openshellVersion: string;
	appliedAt: string | null;
	reportedAt: string;
};

/**
 * Records a collector's report, replacing its last one for that gateway.
 * Returns the state it replaced (null for the first), for the caller to audit
 * only what changed.
 */
export async function recordDelivery(
	device: { id: string; databaseConfigId: string; hostname: string },
	report: DeliveryReport
): Promise<{ previous: { state: DeliveryState; policyHash: string } | null }> {
	const where = { deviceId_gateway: { deviceId: device.id, gateway: report.gateway } };
	const before = await prisma.openShellDelivery.findUnique({ where, select: { state: true, policyHash: true } });
	const data = {
		databaseConfigId: device.databaseConfigId,
		hostname: device.hostname,
		mode: report.mode,
		state: report.state,
		policyHash: report.policyHash,
		translatorVersion: report.translatorVersion,
		organisationVersion: report.organisationVersion,
		environmentVersion: report.environmentVersion,
		sandboxes: report.sandboxes,
		error: report.error,
		openshellVersion: report.openshellVersion,
		appliedAt: report.appliedAt ? new Date(report.appliedAt) : null,
		reportedAt: new Date(),
	};
	await prisma.openShellDelivery.upsert({ where, create: { deviceId: device.id, gateway: report.gateway, ...data }, update: data });
	return { previous: before ? { state: before.state as DeliveryState, policyHash: before.policyHash } : null };
}

/** Every delivery reported for an environment, newest first. Only devices still enrolled. */
export async function listDeliveries(databaseConfigId: string, limit = 200): Promise<DeliveryView[]> {
	const rows = await prisma.openShellDelivery.findMany({
		where: { databaseConfigId, device: { revokedAt: null } },
		orderBy: { reportedAt: "desc" },
		take: limit,
	});
	return rows.map((row) => ({
		deviceId: row.deviceId,
		hostname: row.hostname,
		gateway: row.gateway,
		mode: row.mode,
		state: row.state,
		policyHash: row.policyHash,
		translatorVersion: row.translatorVersion,
		organisationVersion: row.organisationVersion,
		environmentVersion: row.environmentVersion,
		sandboxes: Array.isArray(row.sandboxes) ? (row.sandboxes as SandboxResult[]) : [],
		error: row.error,
		openshellVersion: row.openshellVersion,
		appliedAt: row.appliedAt?.toISOString() ?? null,
		reportedAt: row.reportedAt.toISOString(),
	}));
}
