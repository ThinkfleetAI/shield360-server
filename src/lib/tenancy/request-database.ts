// SHIELD: which database config a signed-in request uses.
//
// The header switcher sends the selected environment as
// `x-shield360-environment`. The database a request, a new API key or a new
// collector install key uses is the current project's config for that
// environment, and only when the user has been given that config
// (DatabaseConfigUser). The per-user `isCurrent` flag is kept only for
// callers that send no environment, such as older clients.
//
// API-key requests never come through here with an environment: they are
// bound to the key's own database config (`x-database-config-id`, set by
// middleware after verifying the key), and the environment header is ignored.
//
// Browser code must not import this file; see active-environment.ts.

import { headers } from "next/headers";
import type { DatabaseConfig } from "@prisma/client";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { SHIELD360_CONTEXT_HEADERS } from "@/constants/shield360-context";
import { getVerifiedApiKeyDatabaseConfigId } from "@/helpers/server/api-key-binding";
import { normalizeProjectEnvironment } from "@/lib/project-environment";
import { DEFAULT_ENVIRONMENT } from "@/lib/tenancy/active-environment";

/**
 * The environment a signed-in request asked for, or undefined when it sent
 * none, is authenticated by an API key, or runs outside a request.
 */
export async function readRequestedEnvironment(): Promise<string | undefined> {
	try {
		const headerStore = await headers();
		// SHIELD: only a verified key binding, never the header alone.
		if (await getVerifiedApiKeyDatabaseConfigId(headerStore)) return undefined;
		return headerStore.get(SHIELD360_CONTEXT_HEADERS.environment)?.trim() || undefined;
	} catch {
		// Outside a Next.js request (scripts, background jobs, unit tests).
		return undefined;
	}
}

/** A request named an environment it cannot use; the message is safe to show. */
export class DatabaseSelectionError extends Error {}

export type ResolveDatabaseConfigInput = {
	userId: string;
	/** The current project, or null for configs that belong to no project. */
	projectId: string | null;
	/** From `x-shield360-environment`; undefined when the request sent none. */
	environment?: string;
};

// Where an older installation still has two configs in one environment, the
// one this user marked current wins, then the oldest.
const ORDER = [{ isCurrent: "desc" as const }, { databaseConfig: { createdAt: "asc" as const } }];

async function findLinkedConfig(userId: string, projectId: string | null, environment?: string) {
	const link = await prisma.databaseConfigUser.findFirst({
		where: {
			userId,
			databaseConfig: environment === undefined ? { projectId } : { projectId, environment },
		},
		select: { databaseConfig: true },
		orderBy: ORDER,
	});
	return link?.databaseConfig ?? undefined;
}

/**
 * The current project's database config for the requested environment.
 *
 * - Environment given: that environment's config the user has access to.
 *   When the project has a config there the user was not given, or has none
 *   there while the user has configs in other environments, it throws a
 *   message naming the environment; it never falls back to another
 *   environment's database.
 * - No environment: the config the user marked current in this project, else
 *   their production config.
 *
 * Returns undefined when the user has no config in the project at all, the
 * "not configured yet" state callers already handle.
 */
export async function resolveDatabaseConfigForRequest({
	userId,
	projectId,
	environment,
}: ResolveDatabaseConfigInput): Promise<DatabaseConfig | undefined> {
	const messages = getMessage();

	if (environment === undefined) {
		const current = await prisma.databaseConfigUser.findFirst({
			where: { userId, isCurrent: true, databaseConfig: { projectId } },
			select: { databaseConfig: true },
		});
		if (current?.databaseConfig) return current.databaseConfig;
		return findLinkedConfig(userId, projectId, DEFAULT_ENVIRONMENT);
	}

	let name: string;
	try {
		name = normalizeProjectEnvironment(environment);
	} catch {
		throw new DatabaseSelectionError(messages.DATABASE_CONFIG_ENVIRONMENT_INVALID);
	}

	const config = await findLinkedConfig(userId, projectId, name);
	if (config) return config;

	const unshared = await prisma.databaseConfig.findFirst({
		where: { projectId, environment: name },
		select: { id: true },
	});
	if (unshared) throw new DatabaseSelectionError(messages.DATABASE_CONFIG_ENVIRONMENT_NO_ACCESS(name));

	const elsewhere = await findLinkedConfig(userId, projectId);
	if (elsewhere) throw new DatabaseSelectionError(messages.DATABASE_CONFIG_ENVIRONMENT_MISSING(name));

	return undefined;
}
