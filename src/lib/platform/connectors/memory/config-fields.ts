/**
 * Shared config-field builders for memory connector descriptors.
 *
 * Reuse the HTTP endpoint/SSRF toggles from the datasource field helpers so
 * memory vendors stay on the same form schema. Labels come from the CE
 * message catalog.
 */

import getMessage from "@/constants/messages";
import {
	allowHttpField,
	allowPrivateNetworkField,
	endpointField,
} from "../datasource/config-fields";
import type { FieldDef } from "../datasource/types";
import type { MemoryFilterField, MemoryFilterKey } from "./types";

export function memoryApiKeyField(): FieldDef {
	const messages = getMessage();
	return {
		key: "apiKey",
		label: messages.DATA_SOURCE_FIELD_API_KEY,
		kind: "password",
		group: "credentials",
	};
}

/** Standard HTTP memory vendor: endpoint, SSRF toggles, and an API key. */
export function memoryHttpVendorFields(opts: { placeholder?: string } = {}): FieldDef[] {
	return [
		{
			...endpointField(opts.placeholder),
			defaultValue: opts.placeholder,
		},
		allowHttpField(),
		allowPrivateNetworkField(),
		memoryApiKeyField(),
	];
}

/** Memory page filters declared on a vendor `describe()`. Custom values are allowed by default. */
export function memoryPageFilters(
	fields: Array<
		| MemoryFilterKey
		| (Pick<MemoryFilterField, "key"> &
				Partial<
					Pick<
						MemoryFilterField,
						"label" | "required" | "writeRequired" | "allowCustom"
					>
				>)
	>
): MemoryFilterField[] {
	const messages = getMessage();
	const labels: Record<MemoryFilterKey, string> = {
		userId: messages.MEMORY_USER_FILTER,
		sessionId: messages.MEMORY_SESSION_FILTER,
		agentId: messages.MEMORY_AGENT_FILTER,
	};
	return fields.map((field) => {
		const spec = typeof field === "string" ? { key: field } : field;
		return {
			key: spec.key,
			label: spec.label || labels[spec.key],
			required: spec.required,
			writeRequired: spec.writeRequired,
			allowCustom: spec.allowCustom !== false,
		};
	});
}

/** Connector settings that opt a connector in to session-start delivery. */
export const MEMORY_DELIVERY_SETTING = "sessionStartDelivery";
export const MEMORY_DELIVERY_SUBJECT_SETTING = "sessionStartSubject";
export const MEMORY_DELIVERY_BRAIN_SETTING = "sessionStartBrainId";

/**
 * Session-start delivery: whether this connector's memory is handed to
 * coding agents when a session starts, and whose. Off unless an
 * administrator turns it on — nothing is delivered by default.
 *
 * `perPerson: false` is for vendors with no notion of a person (their
 * adapter does not advertise `filtersByUser`): only "shared" is offered,
 * and delivery refuses "person" for them whatever the saved setting says.
 */
export function memoryDeliveryFields(opts: { brains?: boolean; perPerson?: boolean } = {}): FieldDef[] {
	const messages = getMessage();
	const perPerson = opts.perPerson !== false;
	const subjects = [
		...(perPerson ? [{ value: "person", label: messages.MEMORY_DELIVERY_SUBJECT_PERSON }] : []),
		{ value: "shared", label: messages.MEMORY_DELIVERY_SUBJECT_SHARED },
	];
	const fields: FieldDef[] = [
		{
			key: MEMORY_DELIVERY_SETTING,
			label: messages.MEMORY_DELIVERY_FIELD_ENABLED,
			description: messages.MEMORY_DELIVERY_FIELD_ENABLED_HELP,
			kind: "switch",
			group: "settings",
			defaultValue: false,
		},
		{
			key: MEMORY_DELIVERY_SUBJECT_SETTING,
			label: messages.MEMORY_DELIVERY_FIELD_SUBJECT,
			description: perPerson
				? messages.MEMORY_DELIVERY_FIELD_SUBJECT_HELP
				: messages.MEMORY_DELIVERY_FIELD_SUBJECT_HELP_SHARED_ONLY,
			kind: "select",
			group: "settings",
			defaultValue: perPerson ? "person" : "shared",
			options: subjects,
			visibleWhen: { key: MEMORY_DELIVERY_SETTING, value: true },
		},
	];
	if (opts.brains) {
		fields.push({
			key: MEMORY_DELIVERY_BRAIN_SETTING,
			label: messages.MEMORY_DELIVERY_FIELD_BRAIN,
			description: messages.MEMORY_DELIVERY_FIELD_BRAIN_HELP,
			kind: "text",
			group: "settings",
			visibleWhen: { key: MEMORY_DELIVERY_SETTING, value: true },
		});
	}
	return fields;
}
