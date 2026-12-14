import { createHash } from "crypto";
import type { ConnectorHealthResult } from "../types";
import {
	DEFAULT_SEVERITY,
	InspectionAdapter,
	InspectionCapabilities,
	InspectionFinding,
	InspectionSubject,
	isCredentialEntity,
	SensitiveEntity,
	UnsupportedInspectionCapabilityError,
} from "./types";

/**
 * Base class for sensitive-data inspection connectors.
 *
 * A vendor adapter implements `capabilities`, `healthCheck` and `inspect`.
 * Everything else here exists so that no adapter has to get the careful parts
 * right on its own: hashing instead of storing, redacting an excerpt, and
 * assigning a severity.
 */
export abstract class BaseInspectionAdapter implements InspectionAdapter {
	abstract readonly type: string;

	abstract capabilities(): InspectionCapabilities;
	abstract healthCheck(): Promise<ConnectorHealthResult>;

	async inspect(_subjects: InspectionSubject[]): Promise<InspectionFinding[]> {
		this.unsupported("inspect");
	}

	protected unsupported(capability: string): never {
		throw new UnsupportedInspectionCapabilityError(this.type, capability);
	}

	/**
	 * Identity of a matched value without the value.
	 *
	 * Salted per entity so that the same hash cannot be compared against a
	 * rainbow table of, say, every nine-digit number.
	 */
	protected hashMatch(entity: SensitiveEntity, value: string): string {
		return createHash("sha256")
			.update(`shield360:${entity}:`)
			.update(value)
			.digest("hex")
			.slice(0, 32);
	}

	/**
	 * A sample safe to show: first and last character of each run, the middle
	 * replaced. Enough to recognise a value you already know, not enough to
	 * learn one you do not.
	 */
	protected redact(value: string): string {
		if (value.length <= 4) return "*".repeat(value.length);
		const head = value.slice(0, 2);
		const tail = value.slice(-2);
		return `${head}${"*".repeat(Math.min(value.length - 4, 12))}${tail}`;
	}

	protected severityFor(entity: SensitiveEntity): InspectionFinding["severity"] {
		return DEFAULT_SEVERITY[entity] ?? "low";
	}

	/** Builds a finding with the safe fields filled in. */
	protected finding(
		subject: InspectionSubject,
		entity: SensitiveEntity,
		match: { value: string; start: number; confidence: number; ruleId: string },
		options?: { excerpt?: boolean }
	): InspectionFinding {
		return {
			subjectId: subject.id,
			source: subject.source,
			field: subject.field,
			entity,
			severity: this.severityFor(entity),
			confidence: match.confidence,
			start: match.start,
			length: match.value.length,
			matchHash: this.hashMatch(entity, match.value),
			// SHIELD: credential findings — a credential keeps no character of its value, only its kind.
			...(options?.excerpt ? { excerpt: isCredentialEntity(entity) ? `[${entity}]` : this.redact(match.value) } : {}),
			ruleId: match.ruleId,
		};
	}
}
