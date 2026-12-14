import crypto from "crypto";
import { hashAPIKey } from "./hash";
import { getDBConfigByUser } from "@/lib/db-config";
import asaw from "@/utils/asaw";
import prisma from "@/lib/prisma";
import { getCurrentUser } from "@/lib/session";
import { throwIfError } from "@/utils/error";
import getMessage from "@/constants/messages";
import { recordOrganisationUsageEvent } from "@/lib/billing/usage-recorder";
import { getCurrentOrganisation } from "@/lib/organisation";
// SHIELD: keys are shown by type marker and record id, never their characters.
import { issuedKeyLabel } from "@/lib/platform/issued-key-label";
// SHIELD: auditor access — an Auditor's membership never backs a key.
import { AUDITOR_ROLE_KEY } from "@/lib/rbac/catalog";

const APIKEY_PREFIX = "shield360-";
const REDACTED_APIKEY_PREFIX = "redacted:sha256:";
const LAST_USED_WRITE_INTERVAL_MS = 5 * 60_000;

/** SHIELD: a refused key creation; `status` is the HTTP status for the route. */
export class APIKeyCreateError extends Error {
	constructor(message: string, readonly status: number) {
		super(message);
	}
}

export interface APIKeyInfo {
	id: string;
	databaseConfigId: string | null;
	createdByUserId?: string | null;
	name?: string;
	createdByUser?: { email: string } | null;
}

function createAPIKey() {
	// Generate 32 random bytes
	const key = crypto.randomBytes(32);

	// Convert the byte array to a Base64 string
	return `${APIKEY_PREFIX}${key.toString("base64")}`;
}

export { hashAPIKey };

function redactedStorageValue(apiKeyHash: string): string {
	return `${REDACTED_APIKEY_PREFIX}${apiKeyHash}`;
}

function isLegacyPlaintextAPIKey(value: string | null | undefined): value is string {
	return typeof value === "string" && value.startsWith(APIKEY_PREFIX);
}

async function upgradeLegacyAPIKey(row: { id: string; apiKey?: string | null }) {
	if (!isLegacyPlaintextAPIKey(row.apiKey)) return;
	const apiKeyHash = hashAPIKey(row.apiKey);
	await prisma.aPIKeys
		.update({
			where: { id: row.id },
			data: {
				apiKey: redactedStorageValue(apiKeyHash),
				apiKeyHash,
				// SHIELD: no preview of the key's characters is stored.
				apiKeyPreview: null,
			},
		})
		.catch(() => undefined);
}

function recordAPIKeyUseThrottled(row: { id: string; lastUsedAt?: Date | null }) {
	const lastUsedAt = row.lastUsedAt?.getTime?.() ?? 0;
	if (Date.now() - lastUsedAt < LAST_USED_WRITE_INTERVAL_MS) return;
	Promise.resolve(
		prisma.aPIKeys.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } })
	).catch(() => undefined);
}

export async function generateAPIKey(name: string) {
	const user = await getCurrentUser();

	throwIfError(!user, getMessage().UNAUTHORIZED_USER);

	const [err, dbConfig] = await asaw(getDBConfigByUser(true));

	throwIfError(err, err);
	throwIfError(!dbConfig?.id, getMessage().DATABASE_CONFIG_NOT_FOUND);

	// SHIELD: only somebody whose key would work may create one, so an Auditor
	// (read-only, expiring) is refused here whatever a route allows.
	if (!(await creatorStillHasAccess({ createdByUserId: user!.id, databaseConfigId: dbConfig.id }))) {
		throw new APIKeyCreateError(getMessage().API_KEY_CREATE_NOT_ALLOWED, 403);
	}

	const apiKey = createAPIKey();
	const apiKeyHash = hashAPIKey(apiKey);

	await prisma.aPIKeys.create({
		data: {
			apiKey: redactedStorageValue(apiKeyHash),
			apiKeyHash,
			// SHIELD: no preview of the key's characters is stored.
			apiKeyPreview: null,
			name,
			databaseConfigId: dbConfig.id,
			createdByUserId: user!.id,
		},
	});

	const currentOrganisation = await getCurrentOrganisation();

	if (currentOrganisation?.id) {
		const periodStart = new Date();
		periodStart.setUTCDate(1);
		periodStart.setUTCHours(0, 0, 0, 0);

		const periodEnd = new Date(periodStart);
		periodEnd.setUTCMonth(periodEnd.getUTCMonth() + 1);

		await recordOrganisationUsageEvent({
			organisationId: currentOrganisation.id,
			featureId: "platform.api-keys",
			periodStart,
			periodEnd,
		});
	}

	return {
		apiKey,
		databaseConfigId: dbConfig.id,
	};
}

/**
 * SHIELD: a key is only as good as its creator's membership. The creator must
 * still belong to the organisation that owns the key's database config (or,
 * for a config not yet in any project, still be linked to that config). One
 * query; a removed member's keys stop working even if revocation was missed.
 * An Auditor's membership does not count: somebody who is only an Auditor of
 * that organisation has no working keys there.
 */
async function creatorStillHasAccess(row: {
	createdByUserId?: string | null;
	databaseConfigId?: string | null;
}): Promise<boolean> {
	if (!row.createdByUserId || !row.databaseConfigId) return false;
	const databaseConfigId = row.databaseConfigId;
	const creator = await prisma.user.findFirst({
		where: {
			id: row.createdByUserId,
			OR: [
				{
					organisations: {
						some: {
							// SHIELD: managed services — a provider never makes a key: they hold no
							// key permission and the request guard refuses /api/api-key.
							role: { not: AUDITOR_ROLE_KEY },
							organisation: {
								projects: {
									some: { databaseConfigs: { some: { id: databaseConfigId } } },
								},
							},
						},
					},
				},
				{
					dbConfigs: {
						some: { databaseConfigId, databaseConfig: { projectId: null } },
					},
				},
			],
		},
		select: { id: true },
	});
	return !!creator;
}

// SHIELD: `recordUse: false` for lookups a route makes after middleware has
// verified the key through /api/auth/verify-key, which records the use, so one
// Bearer request writes lastUsedAt at most once.
export async function getAPIKeyInfo({ apiKey, recordUse = true }: { apiKey: string; recordUse?: boolean }) {
	const recordAPIKeyUse = recordUse ? recordAPIKeyUseThrottled : () => undefined;
	const apiKeyHash = hashAPIKey(apiKey);
	const include = { createdByUser: { select: { email: true } } } as const;

	return await asaw(
		(async () => {
			const hashed = await prisma.aPIKeys.findFirst({
				where: {
					apiKeyHash,
					isDeleted: false,
				},
				include,
			});
			if (hashed) {
				if (!(await creatorStillHasAccess(hashed))) return null;
				recordAPIKeyUse(hashed);
				return hashed;
			}

			if (!apiKey.startsWith(APIKEY_PREFIX)) return null;

			const legacy = await prisma.aPIKeys.findFirst({
				where: {
					apiKey,
					isDeleted: false,
				},
				include,
			});
			if (legacy) {
				await upgradeLegacyAPIKey(legacy);
				if (!(await creatorStillHasAccess(legacy))) return null;
				recordAPIKeyUse(legacy);
			}
			return legacy;
		})()
	);
}

export async function getAllAPIKeys(databaseConfigId?: string) {
	let resolvedDatabaseConfigId = databaseConfigId?.trim() || undefined;
	if (!resolvedDatabaseConfigId) {
		const [err, dbConfig] = await asaw(getDBConfigByUser(true));
		throwIfError(err, err);
		throwIfError(!dbConfig?.id, getMessage().DATABASE_CONFIG_NOT_FOUND);
		resolvedDatabaseConfigId = dbConfig.id;
	}

	const [, data] = await asaw(
		prisma.aPIKeys.findMany({
			where: {
				AND: [
					{
						databaseConfigId: resolvedDatabaseConfigId,
					},
					{ isDeleted: false },
				],
			},
			select: {
				name: true,
				apiKey: true,
				apiKeyHash: true,
				apiKeyPreview: true,
				createdAt: true,
				lastUsedAt: true,
				id: true,
				createdByUser: {
					select: {
						email: true,
					},
				},
			},
			orderBy: {
				createdAt: "desc",
			},
		})
	);

	if (!Array.isArray(data)) {
		return data;
	}

	await Promise.all(
		data.map((row) =>
			!row.apiKeyHash && isLegacyPlaintextAPIKey(row.apiKey)
				? upgradeLegacyAPIKey(row)
				: Promise.resolve()
		)
	);

	// SHIELD: shown by type marker and record id; a stored preview (the key's
	// first and last characters) is never returned.
	return data.map(({ apiKey: _apiKey, apiKeyHash: _apiKeyHash, apiKeyPreview: _apiKeyPreview, ...rest }) => ({
		...rest,
		apiKeyPreview: issuedKeyLabel(APIKEY_PREFIX, (rest as { id?: string }).id || ""),
	}));
}

export async function deleteAPIKey(id: string) {
	const user = await getCurrentUser();
	throwIfError(!user, getMessage().UNAUTHORIZED_USER);

	const [err, dbConfig] = await asaw(getDBConfigByUser(true));
	throwIfError(err, err);
	throwIfError(!dbConfig?.id, getMessage().DATABASE_CONFIG_NOT_FOUND);

	const apiKey = await prisma.aPIKeys.findFirst({
		where: {
			id,
			databaseConfigId: dbConfig.id,
			isDeleted: false,
		},
	});

	if (!apiKey) {
		throw new Error("API key not found");
	}

	await prisma.aPIKeys.update(
		{ where: { id }, data: { isDeleted: true } }
	);

	return [null, { success: true }];
}

export async function hasAnyAPIKeys(): Promise<boolean> {
	const count = await prisma.aPIKeys.count({
		where: { isDeleted: false },
	});
	return count > 0;
}
