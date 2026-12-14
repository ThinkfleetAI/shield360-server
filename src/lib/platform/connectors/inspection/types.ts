import type { ConnectorHealthResult, ConnectorTypeDescriptor } from "../types";

// Contracts for sensitive-data inspection connectors.
//
// The scanner category scans code in a repository. This one scans *content* —
// what people and agents actually wrote — for data that should not be there:
// personal data, card numbers, credentials.
//
// Two rules shape every type below, and both exist because the subject matter
// is the leak itself:
//
//   1. A finding never carries the matched text. It carries what kind of thing
//      was found, where, and a hash. A findings table full of the card numbers
//      it found is a second breach wearing a report's clothes.
//
//   2. An adapter declares whether it sends content off the premises. The
//      built-in detector does not; a cloud vendor does, and an administrator is
//      told so before enabling one rather than after.

/**
 * What was found. Deliberately a small, high-confidence set: a detector that
 * cries wolf is one nobody reads.
 */
export type SensitiveEntity =
	| "email"
	| "phone"
	| "national_id"
	| "payment_card"
	| "bank_account"
	| "ip_address"
	| "postal_address"
	| "person_name"
	| "date_of_birth"
	| "health_term"
	| "credential"
	| "private_key"
	| "api_key"
	| "jwt"
	| "other";

/**
 * SHIELD: credential findings — the kinds that are credentials. No character
 * of a credential is ever kept: their excerpt is the kind alone (`[api_key]`),
 * never a value's first and last characters.
 */
export const CREDENTIAL_ENTITIES: readonly SensitiveEntity[] = Object.freeze(["credential", "api_key", "private_key", "jwt"]);
export const isCredentialEntity = (entity: string): boolean => (CREDENTIAL_ENTITIES as readonly string[]).includes(entity);

export type InspectionSeverity = "critical" | "high" | "medium" | "low";

/** One piece of content handed to an adapter. */
export type InspectionSubject = {
	/** Stable id of the thing inspected, e.g. a span id. */
	id: string;
	/** Where it came from: `otel_traces`, a file path, a table. */
	source: string;
	/** The field the text was read from, e.g. `gen_ai.output.messages`. */
	field: string;
	text: string;
	/** Free-form context an adapter may use, and findings carry back. */
	context?: Record<string, string>;
};

/**
 * One detection.
 *
 * `matchHash` identifies a repeated value across findings — "this same card
 * number appears in eleven places" — without holding the value. `excerpt` is
 * present only when an adapter can redact it safely and the deployment asked
 * for it.
 */
export type InspectionFinding = {
	subjectId: string;
	source: string;
	field: string;
	entity: SensitiveEntity;
	severity: InspectionSeverity;
	/** 0–1, as the detector reports it. */
	confidence: number;
	/** Character offset in the inspected text, for locating it again. */
	start: number;
	length: number;
	/** SHA-256 of the matched value, truncated. Never the value. */
	matchHash: string;
	/** Redacted sample, e.g. `4111 **** **** 1111`. Optional by design. */
	excerpt?: string;
	ruleId: string;
};

export type InspectionCapabilities = {
	/** Entities this adapter can detect. */
	entities: SensitiveEntity[];
	/**
	 * Whether inspecting means sending content to a service outside this
	 * deployment. Surfaced to administrators before they enable it.
	 */
	sendsContentOffPremise: boolean;
	/** Maximum characters per request, when the backend has a limit. */
	maxTextLength?: number;
	/** Whether the adapter can return a redacted excerpt. */
	providesExcerpt?: boolean;
};

export type InspectionTypeDescriptor = Omit<ConnectorTypeDescriptor, "category"> & {
	capabilities: InspectionCapabilities & Record<string, unknown>;
};

export interface InspectionAdapter {
	readonly type: string;
	capabilities(): InspectionCapabilities;
	healthCheck(): Promise<ConnectorHealthResult>;
	/** Findings for these subjects. An adapter may batch as it sees fit. */
	inspect(subjects: InspectionSubject[]): Promise<InspectionFinding[]>;
}

export class UnsupportedInspectionCapabilityError extends Error {
	constructor(type: string, capability: string) {
		super(`The ${type} inspection connector does not support ${capability}.`);
		this.name = "UnsupportedInspectionCapabilityError";
	}
}

/** Default severity per entity, which a deployment can override later. */
export const DEFAULT_SEVERITY: Record<SensitiveEntity, InspectionSeverity> = {
	private_key: "critical",
	credential: "critical",
	api_key: "critical",
	payment_card: "critical",
	national_id: "critical",
	bank_account: "high",
	jwt: "high",
	health_term: "high",
	date_of_birth: "high",
	postal_address: "medium",
	phone: "medium",
	email: "medium",
	person_name: "low",
	ip_address: "low",
	other: "low",
};
