// SHIELD: transports — request bodies, read and checked before anything
// touches the database. The snapshots are never taken from a request: the
// server reads both environments itself.

import getMessage from "@/constants/messages";
import {
	APPROVED_MODELS_KEY,
	ENFORCEMENT_POLICY_KEY,
	TRANSPORT_LIMITS,
	isArtifactType,
	isTransportAction,
	isTransportStatus,
	type ArtifactType,
	type TransportStatus,
} from "./types";
import type { StepInput } from "./workflow";

export type ItemRef = { artifactType: ArtifactType; artifactKey: string };
export type TransportCreate = {
	title: string;
	description: string;
	sourceDatabaseConfigId: string;
	targetDatabaseConfigId: string;
	items: ItemRef[];
	/** Submit for approval straight away rather than keep a draft. */
	submit: boolean;
};

const CONFIG_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Prompt Hub names: anything printable, within the length. */
const PROMPT_NAME = /^[^\u0000-\u001f]{1,200}$/;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export function parseTransportCreate(body: unknown): [string | null, TransportCreate | null] {
	const m = getMessage();
	if (!isRecord(body)) return [m.MALFORMED_INPUTS, null];
	const title = text(body.title);
	if (!title || title.length > TRANSPORT_LIMITS.title) return [m.TRANSPORT_TITLE_REQUIRED(TRANSPORT_LIMITS.title), null];
	const description = body.description === undefined ? "" : text(body.description);
	if (typeof body.description !== "undefined" && typeof body.description !== "string") return [m.MALFORMED_INPUTS, null];
	if (description.length > TRANSPORT_LIMITS.description) return [m.TRANSPORT_DESCRIPTION_TOO_LONG(TRANSPORT_LIMITS.description), null];
	const source = text(body.sourceDatabaseConfigId);
	const target = text(body.targetDatabaseConfigId);
	if (!CONFIG_ID.test(source) || !CONFIG_ID.test(target)) return [m.TRANSPORT_ENVIRONMENTS_REQUIRED, null];
	if (source === target) return [m.TRANSPORT_SAME_ENVIRONMENT, null];
	if (!Array.isArray(body.items) || !body.items.length) return [m.TRANSPORT_NO_ITEMS, null];
	if (body.items.length > TRANSPORT_LIMITS.items) return [m.TRANSPORT_TOO_MANY_ITEMS(TRANSPORT_LIMITS.items), null];
	const items: ItemRef[] = [];
	const seen = new Set<string>();
	for (const raw of body.items) {
		if (!isRecord(raw) || !isArtifactType(raw.artifactType)) return [m.TRANSPORT_INVALID_ITEM, null];
		const type = raw.artifactType;
		let key = text(raw.artifactKey);
		if (type === "prompt") {
			if (!PROMPT_NAME.test(key)) return [m.TRANSPORT_INVALID_ITEM, null];
		} else {
			key = type === "approved_models" ? APPROVED_MODELS_KEY : ENFORCEMENT_POLICY_KEY;
		}
		const id = `${type}:${key}`;
		if (seen.has(id)) return [m.TRANSPORT_DUPLICATE_ITEM, null];
		seen.add(id);
		items.push({ artifactType: type, artifactKey: key });
	}
	if (body.submit !== undefined && typeof body.submit !== "boolean") return [m.MALFORMED_INPUTS, null];
	return [null, { title, description, sourceDatabaseConfigId: source, targetDatabaseConfigId: target, items, submit: body.submit === true }];
}

export function parseTransportStep(body: unknown): [string | null, StepInput | null] {
	const m = getMessage();
	if (!isRecord(body)) return [m.MALFORMED_INPUTS, null];
	if (!isTransportAction(body.action)) return [m.TRANSPORT_INVALID_ACTION, null];
	if (body.reason !== undefined && typeof body.reason !== "string") return [m.MALFORMED_INPUTS, null];
	return [null, { action: body.action, reason: typeof body.reason === "string" ? body.reason.slice(0, TRANSPORT_LIMITS.reason + 1) : undefined }];
}

export type TransportFilters = { status: TransportStatus | "open" | null };

export function parseTransportFilters(params: URLSearchParams): [string | null, TransportFilters | null] {
	const status = params.get("status") || "";
	if (!status) return [null, { status: null }];
	if (status === "open" || isTransportStatus(status)) return [null, { status }];
	return [getMessage().TRANSPORT_INVALID_FILTER, null];
}
