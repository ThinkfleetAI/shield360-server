// SHIELD: security cases — who a case or a review item is about.
//
// A case never stores a person's (or machine's) name in the clear. It keeps:
//
//   subjectHash    a keyed hash of the name, per environment: stable, so the
//                  same person's cases group together and a screen can show
//                  a pseudonym ("Person 3f9a1c"); meaningless outside it
//   subjectSealed  the name, encrypted with the deployment's key, for the
//                  audited reveal only
//
// A name that cannot be sealed (no key configured) is not kept at all: the
// case keeps the hash and cannot be revealed.

import { createHmac } from "crypto";
import { decryptValue, encryptValue } from "@/utils/crypto";
import { CASE_LIMITS, isSubjectType, type SubjectType } from "./types";

export type SealedSubject = { subjectType: SubjectType; subjectHash: string; subjectSealed: string | null };

const secret = () => process.env.SHIELD360_VAULT_ENCRYPTION_KEY || process.env.NEXTAUTH_SECRET || process.env.CRON_JOB_SECRET || "shield360-cases";

const normalise = (value: string) => value.trim().toLowerCase();

/** The keyed hash of a subject in one environment. */
export function subjectHash(tenantId: string, type: SubjectType, value: string): string {
	return createHmac("sha256", secret()).update(`${tenantId}\u0001${type}\u0001${normalise(value)}`).digest("hex").slice(0, 32);
}

/** A subject as stored, or null when there is nobody to name. */
export function sealSubject(tenantId: string, type: unknown, value: unknown): SealedSubject | null {
	if (!isSubjectType(type) || typeof value !== "string") return null;
	const name = value.trim().slice(0, CASE_LIMITS.subject);
	if (!name) return null;
	let sealed: string | null = null;
	try {
		sealed = encryptValue(name);
	} catch {
		sealed = null;
	}
	return { subjectType: type, subjectHash: subjectHash(tenantId, type, name), subjectSealed: sealed };
}

/** The name behind a sealed subject; null when it cannot be read. */
export function unsealSubject(sealed: string | null | undefined): string | null {
	if (!sealed) return null;
	const value = decryptValue(sealed, { logErrors: false });
	// decryptValue hands back its input when it cannot decrypt it.
	return value && value !== sealed ? value : null;
}
