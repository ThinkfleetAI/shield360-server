/**
 * Neutral connector contracts shared by all integration categories.
 *
 * Connector instances are configuration records. Category-specific adapters
 * (datasource, notification, memory, etc.) own their runtime methods.
 */

import type { ConnectorSetupGuide } from "./setup-guides";

export type ConnectorCategory =
	| "datasource"
	| "notification"
	| "memory"
	| "scanner"
	/** Sensitive-data inspection of content, as distinct from scanning code. */
	| "inspection"
	| "repository"
	/** Document stores agents may be granted: SharePoint, OneDrive, Google Drive. */
	| "documents"
	/** Who people are and what state their devices are in: Entra ID, Intune, Defender, CrowdStrike, Rapid7, Datadog. */
	| "identity"
	/** What AI vendors billed and who holds their seats: OpenAI, Anthropic, Copilot, Cursor, ChatGPT, Azure, Bedrock. */
	| "spend"
	| "vector-store"
	| "model-provider"
	/** Org-wide email scanning for phishing, BEC, and social engineering: M365 Mail. */
	| "email_security";

export type ConnectorScope = "organisation" | "project";

export type ConnectorStatus = "active" | "disabled" | "error";

export interface ConnectorField {
	key: string;
	label: string;
	kind: "text" | "password" | "url" | "email" | "number" | "boolean" | "select" | "switch" | "vault-key";
	/** Where the form shows it: settings, or the write-only credentials. */
	group?: "settings" | "credentials";
	description?: string;
	secret?: boolean;
	required?: boolean;
	placeholder?: string;
	options?: { value: string; label: string }[];
	defaultValue?: string | number | boolean;
}

export interface ConnectorCapabilities {
	[key: string]: boolean | string | number | string[] | undefined;
}

export interface ConnectorTypeDescriptor {
	type: string;
	category: ConnectorCategory;
	displayName: string;
	description?: string;
	icon?: string;
	scope: ConnectorScope | "either";
	configFields: ConnectorField[];
	capabilities: ConnectorCapabilities;
	internal?: boolean;
	/** Commercial availability marker; CE defaults to free when omitted. */
	plan?: "free" | "enterprise";
	/** Where the step-by-step setup guide for this type lives in the docs. */
	setupGuide?: ConnectorSetupGuide;
}

export interface ConnectorInstanceDescriptor {
	id: string;
	type: string;
	category: ConnectorCategory;
	name: string;
	organisationId?: string | null;
	projectId?: string | null;
	environment?: string;
	settings: Record<string, unknown>;
	secretRef?: string | null;
	status?: ConnectorStatus;
}

export interface ConnectorHealthResult {
	ok: boolean;
	message?: string;
	latencyMs?: number;
}

export interface ConnectorRuntime {
	healthCheck(): Promise<ConnectorHealthResult>;
}

export interface ConnectorTypeRegistration {
	descriptor: ConnectorTypeDescriptor;
	create?: (instance: ConnectorInstanceDescriptor) => ConnectorRuntime;
}
