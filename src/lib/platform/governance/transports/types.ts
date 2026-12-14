// SHIELD: transports — the shapes.
//
// Code reaches production through Git and CI; AI artifacts (Prompt Hub
// prompts, the approved-model list, the enforcement policy) are changed in
// place. A transport bundles changes to those artifacts made in one
// environment of a project, routes them for approval by a second person,
// releases them into another environment of the same project, and can roll
// them back. Every item keeps the target's state before and after, so the
// diff, the release and the rollback all work from what was approved.
//
//   draft ─submit→ submitted ─approve→ approved ─release→ released ─rollback→ rolled_back
//   submitted ─withdraw→ draft         submitted ─reject→ rejected
//
// Kept free of server imports so the screens can use it too.

export const TRANSPORT_STATUSES = ["draft", "submitted", "approved", "rejected", "released", "rolled_back"] as const;
export type TransportStatus = (typeof TRANSPORT_STATUSES)[number];
export const isTransportStatus = (v: unknown): v is TransportStatus => typeof v === "string" && (TRANSPORT_STATUSES as readonly string[]).includes(v);

/** Steps the requester takes on their own transport. */
export const REQUESTER_ACTIONS = ["submit", "withdraw"] as const;
/** Steps somebody with the manage permission takes. Approve and reject are never the requester's. */
export const MANAGER_ACTIONS = ["approve", "reject", "release", "rollback"] as const;
export type TransportAction = (typeof REQUESTER_ACTIONS)[number] | (typeof MANAGER_ACTIONS)[number];
export const TRANSPORT_ACTIONS: readonly TransportAction[] = [...REQUESTER_ACTIONS, ...MANAGER_ACTIONS];
export const isTransportAction = (v: unknown): v is TransportAction => typeof v === "string" && (TRANSPORT_ACTIONS as readonly string[]).includes(v);
export type TransportEventAction = TransportAction | "create";

/** What a transport can carry in this version. */
export const ARTIFACT_TYPES = ["prompt", "approved_models", "enforcement_policy"] as const;
export type ArtifactType = (typeof ARTIFACT_TYPES)[number];
export const isArtifactType = (v: unknown): v is ArtifactType => typeof v === "string" && (ARTIFACT_TYPES as readonly string[]).includes(v);

/** The one key of the singleton artifacts: an environment has one approved list and one set of policy overrides. */
export const APPROVED_MODELS_KEY = "approved-models";
export const ENFORCEMENT_POLICY_KEY = "enforcement-overrides";

export const TRANSPORT_LIMITS = {
	title: 120,
	description: 2000,
	reason: 1000,
	/** A rejection or rollback says why in at least this many characters. */
	reasonMin: 5,
	items: 20,
	promptName: 200,
	version: 64,
	/** Characters of prompt text a snapshot keeps. Prompt Hub's own limit is lower. */
	promptText: 100_000,
	/** Rows one list returns. */
	list: 500,
	/** Lines the text diff compares; beyond it the diff says it was cut. */
	diffLines: 2000,
} as const;

/** A prompt as one environment serves it. */
export type PromptSnapshot = {
	/** The version an SDK gets when it asks for the prompt without a version; "" when the environment has none. */
	version: string;
	text: string;
	/** True when the environment is pinned to the version (a transport released it). */
	pinned?: boolean;
};

/** The approved-model list as the governance page stores it. */
export type ApprovedModelsSnapshot = { enabled: boolean; providers: string[]; models: string[] };

/** An environment's enforcement-policy overrides: where it differs from the organisation's policy. */
export type EnforcementSnapshot = { overrides: Record<string, unknown> };

export type ArtifactSnapshot = PromptSnapshot | ApprovedModelsSnapshot | EnforcementSnapshot;

/** One artifact's change, as approved. */
export type TransportItem = {
	id: string;
	artifactType: ArtifactType;
	/** Prompt name; the fixed key for the singletons. */
	artifactKey: string;
	/** What people call it. */
	artifactName: string;
	/** A short label of each side: a prompt version, or a hash of the settings. */
	fromVersion: string;
	toVersion: string;
	/** The target's state when the transport was made. Rollback restores it. */
	before: ArtifactSnapshot;
	/** The state the release puts in the target. */
	after: ArtifactSnapshot;
};

/** What a release or rollback did to one item. Codes, never text. */
export type ReleaseOutcome = "applied" | "already" | "conflict" | "failed";
export type ReleaseLogEntry = {
	at: string;
	/** release | rollback */
	action: "release" | "rollback";
	itemId: string;
	artifactType: ArtifactType;
	outcome: ReleaseOutcome;
	code: string;
};

export type TransportEvent = {
	id: string;
	action: TransportEventAction;
	fromStatus: TransportStatus | null;
	toStatus: TransportStatus;
	actorUserId: string | null;
	createdAt: string;
};

export type TransportView = {
	id: string;
	/** TR-<number>, unique within the project. */
	reference: string;
	title: string;
	description: string;
	status: TransportStatus;
	sourceDatabaseConfigId: string;
	targetDatabaseConfigId: string;
	sourceEnvironment: string;
	targetEnvironment: string;
	requesterUserId: string;
	approverUserId: string | null;
	releasedByUserId: string | null;
	rolledBackByUserId: string | null;
	decisionReason: string;
	rollbackReason: string;
	submittedAt: string | null;
	decidedAt: string | null;
	releasedAt: string | null;
	rolledBackAt: string | null;
	createdAt: string;
	updatedAt: string;
	items: TransportItem[];
	releaseLog: ReleaseLogEntry[];
};

export type TransportDetail = TransportView & { events: TransportEvent[] };

/** A cuid, as Prisma makes them. */
export const isTransportId = (v: unknown): v is string => typeof v === "string" && /^[a-z0-9]{20,40}$/.test(v);

export const transportReference = (number: number) => `TR-${String(number).padStart(4, "0")}`;
