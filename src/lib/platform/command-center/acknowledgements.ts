import { createHash } from "crypto";
import prisma from "@/lib/prisma";

// SHIELD: business command centers — items a person marked as expected, held
// to one database config and one period. Every read and write names the
// config, so a key from another environment is never seen or changed.
//
// The item is stored as its dimension and a hash of its name ("person:3f2a…"),
// never the name itself: a person's spike would otherwise keep their name in a
// table that outlives the spend report it came from.

export const ACK_KINDS = ["spend_spike"] as const;
export type AckKind = (typeof ACK_KINDS)[number];

/** `<dimension>:<name>`: the dimension is a word, the name what a report row is keyed by. */
// eslint-disable-next-line no-control-regex
const ITEM_KEY = /^(app|model|tool|team|person):[^\u0000-\u001f\u007f]{1,200}$/;
const PERIOD_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

export const isAckItemKey = (value: unknown): value is string => typeof value === "string" && ITEM_KEY.test(value);
export const isPeriodKey = (value: unknown): value is string => typeof value === "string" && PERIOD_KEY.test(value);

/** What is stored for an item: its dimension and the SHA-256 of its name, truncated. */
export function ackKey(itemKey: string): string {
	const at = itemKey.indexOf(":");
	const dimension = at > 0 ? itemKey.slice(0, at) : "item";
	return `${dimension}:${createHash("sha256").update(itemKey.slice(at + 1)).digest("hex").slice(0, 32)}`;
}

export type AckScope = { organisationId: string; projectId: string; databaseConfigId: string; userId: string };

/** The stored (hashed) keys of the items marked expected; compare with ackKey(). */
export async function expectedKeys(databaseConfigId: string, kind: AckKind, periodKey: string): Promise<string[]> {
	const rows = await prisma.commandCenterAcknowledgement.findMany({
		where: { databaseConfigId, kind, periodKey },
		select: { itemKey: true },
		take: 1000,
	});
	return rows.map((r) => r.itemKey);
}

/** Mark an item expected for the period; marking it twice is not an error. */
export async function markExpected(scope: AckScope, kind: AckKind, itemKey: string, periodKey: string): Promise<{ created: boolean }> {
	const stored = ackKey(itemKey);
	const existing = await prisma.commandCenterAcknowledgement.findFirst({ where: { databaseConfigId: scope.databaseConfigId, kind, itemKey: stored, periodKey }, select: { id: true } });
	if (existing) return { created: false };
	await prisma.commandCenterAcknowledgement.create({
		data: {
			organisationId: scope.organisationId,
			projectId: scope.projectId,
			databaseConfigId: scope.databaseConfigId,
			kind,
			itemKey: stored,
			periodKey,
			createdByUserId: scope.userId,
		},
	});
	return { created: true };
}

/** Raise it again. */
export async function unmarkExpected(scope: AckScope, kind: AckKind, itemKey: string, periodKey: string): Promise<{ removed: number }> {
	const { count } = await prisma.commandCenterAcknowledgement.deleteMany({ where: { databaseConfigId: scope.databaseConfigId, organisationId: scope.organisationId, kind, itemKey: ackKey(itemKey), periodKey } });
	return { removed: count };
}
