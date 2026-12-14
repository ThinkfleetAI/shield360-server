import type { Prisma } from "@prisma/client";

// Every PostgreSQL model, and what offboarding does with it.
//
// The PostgreSQL counterpart of tables.ts and person-sources.ts. Each model
// says three things:
//
//   export    whether an organisation export includes it (and in which record
//             set, scoped how), or why it is left out;
//   deletion  how deleting the organisation removes it: an explicit delete in
//             deletion.ts, a database cascade through a named relation, or
//             why it is kept;
//   person    whether it holds data about a monitored person (someone the
//             collector reports on, not a Shield360 administrator), and if so
//             how a person export and erasure treat it.
//
// The record is keyed by Prisma.ModelName, so a model added to schema.prisma
// and not classified here fails the type check; the tests read the schema at
// run time as well, check every cascade claim against the relation's
// onDelete, and check the export and deletion code against these claims.

/** How an included record set is narrowed to the organisation. */
export type ExportScope =
	/** The organisation's own row. */
	| "organisation-id"
	/** organisationId = the organisation. */
	| "organisation"
	/** Its project belongs to the organisation. */
	| "project"
	/** databaseConfigId is one of the organisation's configs. */
	| "config"
	/** Written inside another set's rows (the parent's scope applies). */
	| "nested";

export type ExportRule =
	| { include: true; set: string; scope: ExportScope; note?: string }
	| { include: false; reason: string };

export type DeletionRule =
	| { kind: "explicit"; note?: string }
	/** Removed by the database when a row it points at is deleted, through these relation fields. */
	| { kind: "cascade"; via: string[] }
	| { kind: "retained"; reason: string };

export type PersonRule =
	| { holds: false; reason?: string }
	| {
			holds: true;
			/** The set it is written to in a person export, or why it is not. */
			export: { set: string } | { reason: string };
			/** What erasure does with the person's rows. */
			erasure: "deleted" | "deleted-or-neutralised" | "field-cleared" | "retained";
			note: string;
	  };

export type ModelClass = { export: ExportRule; deletion: DeletionRule; person: PersonRule };

const ADMINS = "Shield360's own users (the customer's administrators), not people the collector reports on.";
const noPerson: PersonRule = { holds: false };

export const POSTGRES_MODELS = {
	// Sign-in and accounts
	Account: {
		export: { include: false, reason: "Sign-in provider links holding OAuth tokens." },
		deletion: { kind: "cascade", via: ["user"] },
		person: { holds: false, reason: ADMINS },
	},
	Session: {
		export: { include: false, reason: "Sign-in sessions and their tokens." },
		deletion: { kind: "cascade", via: ["user"] },
		person: { holds: false, reason: ADMINS },
	},
	User: {
		export: { include: true, set: "members", scope: "nested", note: "id, email, name and createdAt of each member; never the password." },
		deletion: { kind: "explicit", note: "Only accounts that belong to no other organization; a shared account is global and kept." },
		person: { holds: false, reason: ADMINS },
	},
	VerificationRequest: {
		export: { include: false, reason: "Short-lived sign-in tokens." },
		deletion: { kind: "retained", reason: "Global: keyed by email address, not by organization, and expires on its own." },
		person: { holds: false, reason: ADMINS },
	},

	// Organisation and projects
	Organisation: {
		export: { include: true, set: "organisation", scope: "organisation-id" },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	DataExport: {
		export: { include: false, reason: "The exports themselves; an archive does not contain the list of archives." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: {
			holds: true,
			export: { reason: "A person export is the answer to the request, not part of it." },
			erasure: "retained",
			note: "Names the person as its subject. The archive expires after seven days and is removed by the expiry job; it answers the person's own access request.",
		},
	},
	// SHIELD: the background ClickHouse login of a provisioned tenant.
	DatabaseConfigBackgroundCredential: {
		export: { include: false, reason: "A ClickHouse login's encrypted password." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	// SHIELD: telemetry queries run in the background.
	TelemetryQueryJob: {
		export: { include: false, reason: "Background query records and their short-lived result archives; the telemetry itself is exported from ClickHouse." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "A filter over telemetry and who asked for it (an administrator); results expire after seven days." },
	},
	OrganisationTombstone: {
		export: { include: false, reason: "Written after the organization is deleted; none exists while it can export." },
		deletion: { kind: "retained", reason: "The evidence that the deletion happened." },
		person: noPerson,
	},
	// SHIELD: plans (cloud only).
	OrganisationPlan: {
		export: { include: false, reason: "The hosted plan and its Base316 ids: billing state Base316 holds and exports, not the organization's data." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	// SHIELD: hosted fair use (cloud only).
	HostedUsage: {
		export: { include: false, reason: "Monthly counts of what the hosted service paid for (tokens, messages, spans): billing state, not the organization's data." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	// SHIELD: app limits (SaaS).
	AppAdmission: {
		export: { include: false, reason: "Which production apps counted against the hosted plan each month: billing state; the apps and their calls are exported with usage_snapshots." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Application (service) names per month; no people." },
	},
	AppRefusal: {
		export: { include: false, reason: "Production apps refused over the hosted plan's count each month, and how many spans: billing state, not the organization's data." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Application (service) names and counts; no people." },
	},
	// SHIELD: four-pillar billing (SaaS).
	Base316UsageReport: {
		export: { include: false, reason: "Daily usage figures reported to Base316 for billing, and whether each was accepted: billing state, not the organization's data." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Counts per day and meter; no people." },
	},
	ProtectedAppMonth: {
		export: { include: false, reason: "Which apps were protected (RASP or Edge) each month, for the Security add-on's count: billing state." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Application (service) names per month; no people." },
	},
	BillingWebhookEvent: {
		export: { include: false, reason: "Ids of Base316 deliveries already handled; no payload is kept." },
		deletion: { kind: "retained", reason: "Ids only, pruned by the plans job after 90 days." },
		person: noPerson,
	},
	RetiredTenantDatabase: {
		export: { include: false, reason: "Where an old tenant database waits to be dropped; its contents were moved out of reach when the project changed server." },
		deletion: { kind: "retained", reason: "The plans job drops the database after its grace period, also once the organization is gone, and keeps the row as the receipt." },
		person: noPerson,
	},
	Project: {
		export: { include: true, set: "projects", scope: "organisation" },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	ProjectEnvironment: {
		export: { include: true, set: "project_environments", scope: "project" },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	ConnectorInstance: {
		export: { include: true, set: "connectors", scope: "organisation", note: "Organization or project connectors; settings redacted, secret reference reported only as present." },
		deletion: { kind: "cascade", via: ["organisation", "project"] },
		person: noPerson,
	},
	ConnectorBinding: {
		export: { include: true, set: "connector_bindings", scope: "nested", note: "Bindings of the organization's connectors; metadata redacted." },
		deletion: { kind: "cascade", via: ["connector"] },
		person: noPerson,
	},
	OrganisationUser: {
		export: { include: true, set: "members", scope: "organisation" },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: ADMINS },
	},
	ProjectUser: {
		export: { include: true, set: "project_members", scope: "project" },
		deletion: { kind: "cascade", via: ["project"] },
		person: { holds: false, reason: ADMINS },
	},
	OrganisationInvitedUser: {
		export: { include: true, set: "invitations", scope: "organisation" },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: ADMINS },
	},
	Role: {
		export: { include: true, set: "roles", scope: "organisation", note: "The organization's own roles and the system roles they build on." },
		deletion: { kind: "explicit", note: "The organization's own roles; system roles are global and kept." },
		person: noPerson,
	},

	// Database configs and what hangs off them
	DatabaseConfig: {
		export: { include: true, set: "database_configs", scope: "project", note: "Not the password, and not `query` (its headers can carry credentials)." },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	// SHIELD: the platform-made SELECT-only ClickHouse login; a credential, not customer data.
	DatabaseConfigReadCredential: {
		export: { include: false, reason: "A ClickHouse login the platform made for reads; a credential, never exported." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	DatabaseConfigUser: {
		export: { include: true, set: "database_config_members", scope: "config" },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	DatabaseConfigInvitedUser: {
		export: { include: true, set: "database_config_invitations", scope: "config" },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	CollectorPolicy: {
		export: { include: true, set: "collector_policies", scope: "config", note: "Not the fingerprint key." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	// SHIELD: the organisation's own cloud AI endpoints, for collectors.
	CollectorAiEndpoints: {
		export: { include: true, set: "collector_ai_endpoints", scope: "config" },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	// SHIELD: central policy.
	EnforcementPolicy: {
		export: { include: true, set: "enforcement_policies", scope: "organisation" },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	EnforcementPolicyOverride: {
		export: { include: true, set: "enforcement_policy_overrides", scope: "config" },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	// SHIELD: policy targeting — the enforcement policy for directory groups and named people.
	EnforcementTarget: {
		export: { include: true, set: "enforcement_targets", scope: "organisation" },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: {
			holds: true,
			export: { set: "enforcement_targets" },
			erasure: "deleted",
			note: "A person target is keyed by the person's account name or e-mail. Erasure deletes it, so they follow their directory groups and the organization's policy again. Group targets name no one.",
		},
	},
	// SHIELD: change control — settings, changes waiting for approval, enforcement policy versions.
	PolicyChangeControl: {
		export: { include: true, set: "policy_change_control", scope: "organisation" },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: ADMINS },
	},
	PendingPolicyChange: {
		export: { include: true, set: "pending_policy_changes", scope: "organisation" },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Policy and detection-rule changes and who made and decided them: " + ADMINS },
	},
	EnforcementPolicyVersion: {
		export: { include: true, set: "enforcement_policy_versions", scope: "organisation" },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Copies of the enforcement policy as it was saved." },
	},
	// SHIELD: data retention — what the organisation stores, and where an environment stores less.
	DataRetentionPolicy: {
		export: { include: true, set: "data_retention_policies", scope: "organisation" },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	// SHIELD: AI account identity — the organisation's settings, and which AI account each tool is signed in to.
	AiAccountSettings: {
		export: {
			include: true,
			set: "ai_account_settings",
			scope: "organisation",
			note: "Approved Anthropic organizations, ChatGPT workspaces, Cursor teams and email domains, and the email setting. Not the hash key.",
		},
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	AiAccountIdentity: {
		export: {
			include: true,
			set: "ai_account_identities",
			scope: "config",
			note: "Per person, computer and tool: plan tier, account kind, vendor organization id, the email or GitHub login as its masked form and keyed hash (never the full form, which is seen only through the audited reveal), first and last seen. Never a token or a key.",
		},
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: {
			holds: true,
			export: { set: "ai_account_identities" },
			erasure: "deleted",
			note: "Which AI accounts the person's tools were signed in to, matched by their collector user name. Erasure deletes the readings; readings not seen for a year are deleted anyway.",
		},
	},
	// SHIELD: Claude plan limits and extra usage, as Claude Code reported them.
	AiPlanUsageReading: {
		export: {
			include: true,
			set: "ai_plan_usage_readings",
			scope: "config",
			note: "Per person, machine and fetch (the account hash is not exported): plan, rate-limit tier, five-hour and weekly limit use, and extra usage billed in the month as Anthropic reported it to Claude Code. No email, token or key.",
		},
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: {
			holds: true,
			export: { set: "ai_plan_usage_readings" },
			erasure: "deleted",
			note: "The person's Claude plan limits and extra usage, matched by their collector user name. Erasure deletes the readings; readings older than 400 days are deleted anyway.",
		},
	},
	DataRetentionOverride: {
		export: { include: true, set: "data_retention_overrides", scope: "config" },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	CollectionOverride: {
		export: { include: true, set: "collection_overrides", scope: "config" },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: {
			holds: true,
			export: { set: "collection_overrides" },
			erasure: "deleted-or-neutralised",
			note: "Deleted, so the person follows the organization's levels again; or, with stopCollecting, kept at the lowest levels under a neutral name. The account name key stays so the narrowing is still enforced.",
		},
	},
	AttestationKey: {
		export: { include: true, set: "attestation_keys", scope: "config", note: "The public half only; never the encrypted private key." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	// SHIELD: activity provenance integrity.
	RetiredAttestationKey: {
		export: { include: false, reason: "Public keys of rotated signing keys; every activity provenance export carries the ones its checkpoints name." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	ProvenanceChainHead: {
		export: { include: false, reason: "The position and last hash of the provenance hash chain; carried in every activity provenance export." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	ProvenanceTombstone: {
		export: { include: false, reason: "Hashes and sequence numbers of erased provenance records, no content; every activity provenance export carries the ones in its range." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	ProvenanceRecordClaim: {
		export: { include: false, reason: "Record ids (hashes) of chained provenance records, kept for 24 hours so a resent span is chained once; no content." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	ProvenanceCheckpoint: {
		export: { include: false, reason: "Signed checkpoints over the provenance hash chain; every activity provenance export carries the ones covering its records." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	IngestPipelinePolicy: {
		export: { include: true, set: "ingest_pipeline_policies", scope: "config" },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	ApprovedModelsPolicy: {
		export: { include: true, set: "approved_models_policies", scope: "config" },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	// SHIELD: OpenShell enforcement — where the policy is delivered, and what collectors applied.
	OpenShellTarget: {
		export: { include: true, set: "openshell_targets", scope: "config" },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	OpenShellDelivery: {
		export: { include: true, set: "openshell_deliveries", scope: "config", note: "Machine names, OpenShell gateway and sandbox names, policy versions, results and scrubbed errors. Not the policy hash." },
		deletion: { kind: "cascade", via: ["databaseConfig", "device"] },
		person: noPerson,
	},
	// SHIELD: the AI inventory. The facts about each asset are recomputed from
	// telemetry; only what people recorded about it is stored.
	AiInventoryRecord: {
		export: { include: true, set: "ai_inventory_records", scope: "config", note: "Owner (and the member assigned, as a user id), risk rating and rationale, notes, review date and status of each asset." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: {
			holds: true,
			export: { set: "ai_inventory_records" },
			erasure: "field-cleared",
			note: "The owner, risk rationale and notes are free text that may name a person. A person export includes every entry that names them; erasure clears those fields and keeps the entry, so the asset stays in the register.",
		},
	},
	// SHIELD: NAIC AI system register.
	AiSystemProfile: {
		export: {
			include: true,
			set: "ai_system_profiles",
			scope: "config",
			note: "Each AI system or model's NAIC profile: operation areas, lines of business, model types, decision role, consumer and financial impact, development and vendor, limitations and risks, the tiering answers, the tier set by hand with its reason, and the residual risk.",
		},
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Describes AI systems and models: how they are used, their impact and risk. No field is for a person, and the collector reports nothing into it." },
	},
	AiRiskMethodology: {
		export: { include: true, set: "ai_risk_methodology", scope: "organisation", note: "The materiality threshold, why it is appropriate, who set it and when, and the risk criteria." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "The organization's own risk methodology; who set the threshold is a role or committee typed by an administrator." },
	},
	// SHIELD: the AI risk register.
	AiRisk: {
		export: { include: true, set: "ai_risks", scope: "config", note: "Each risk with its likelihood, impact, treatment, owner, acceptance and evidence summary." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: {
			holds: true,
			export: { set: "ai_risks" },
			erasure: "field-cleared",
			note: "The title, description, treatment plan, owner and acceptance rationale are free text that may name a person. A person export includes every risk that names them; erasure clears those fields (the title becomes a neutral one) and keeps the risk.",
		},
	},
	// SHIELD: Statement of Applicability.
	ControlApplicability: {
		export: { include: true, set: "control_applicability", scope: "config", note: "Each control's applicability, justification, owner, evidence reference, review cadence and last review." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: {
			holds: true,
			export: { set: "control_applicability" },
			erasure: "field-cleared",
			note: "The justification, owner, evidence reference and reviewer are free text that may name a person. A person export includes every entry that names them; erasure clears those fields (a justification becomes a neutral one) and keeps the entry.",
		},
	},
	// SHIELD: EU AI Act — the organisation's roles in an environment.
	EuAiActProfile: {
		export: { include: true, set: "eu_ai_act_profiles", scope: "config", note: "The organization's EU AI Act roles in each environment and the facts that decide which Articles apply." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Roles and yes/no facts about the organization; the user who saved them is one of Shield360's own users, named by id only." },
	},
	// SHIELD: EU AI Act — each AI system's classification, transparency checklist and document references.
	EuAiActSystem: {
		export: { include: true, set: "eu_ai_act_systems", scope: "config", note: "Each AI system's EU AI Act class, Annex III area, role, Art. 50 checklist, EU database id and Annex IV document references." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Describes an AI system: its class, area, checklist and where its documents are. Owners stay in the AI inventory; the user who saved it is named by id only." },
	},
	// SHIELD: EU AI Act Art. 73 — the serious incident register.
	AiSeriousIncident: {
		export: { include: true, set: "ai_serious_incidents", scope: "config", note: "Each serious incident: the system, category, awareness time, reporting deadline, status, report dates, authority, reference and corrective action." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: {
			holds: true,
			export: { set: "ai_serious_incidents" },
			erasure: "field-cleared",
			note: "The title, summary, authority, reference and corrective action are free text that may name a person. A person export includes every incident whose text names them; erasure clears that text (the title becomes a neutral one) and keeps the incident, its dates and its deadline.",
		},
	},
	// SHIELD: EU AI Act Art. 4 — AI literacy records.
	AiLiteracyRecord: {
		export: { include: true, set: "ai_literacy_records", scope: "config", note: "Each completed AI literacy training or acknowledgement: the member (a user id), the course, when and until when, and where its evidence is." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: {
			holds: true,
			export: { set: "ai_literacy_records" },
			erasure: "deleted",
			note: "A record says a member completed a course. A person export includes the person's own records (found by their account's email); erasure deletes them.",
		},
	},
	// SHIELD: control status history.
	ControlStatusSnapshot: {
		export: {
			include: true,
			set: "control_status_history",
			scope: "config",
			note: "Each framework control's status per UTC day, its checks counted by status and the check ids behind a gap. No free text.",
		},
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Statuses, counts and check ids per control and day; no person, user identifier or free text." },
	},
	// SHIELD: evidence packages.
	EvidencePackage: {
		export: {
			include: true,
			set: "evidence_packages",
			scope: "config",
			note: "Each evidence package generated: its id, framework, period, manifest SHA-256, signing key id, file count, who generated it (a user id) and when. Never its contents.",
		},
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Package ids, periods and hashes; the generator is one of Shield360's own users (an administrator), named by id only." },
	},
	// SHIELD: findings (nonconformities) and corrective actions.
	ComplianceFinding: {
		export: {
			include: true,
			set: "compliance_findings",
			scope: "config",
			note: "Each finding with its source, linked controls and risk, severity, owner, due date, status, what was recorded at each step (containment, root cause, action, effectiveness, acceptance) and when.",
		},
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: {
			holds: true,
			export: { set: "compliance_findings" },
			erasure: "field-cleared",
			note: "The title, description, owner, approver and the text recorded at each step are free text that may name a person. A person export includes every finding that names them; erasure clears those fields (the title becomes a neutral one) and keeps the finding and its steps.",
		},
	},
	ComplianceFindingEvent: {
		export: {
			include: true,
			set: "compliance_finding_events",
			scope: "config",
			note: "Each step of each finding: the action, the statuses before and after, the names of the fields set, the effectiveness basis, who (a user id) and when. No free text.",
		},
		deletion: { kind: "cascade", via: ["finding", "databaseConfig"] },
		person: { holds: false, reason: "Actions, statuses and field names; the actor is one of Shield360's own users (an administrator), named by id only." },
	},
	// SHIELD: internal audits (ISO/IEC 42001 clause 9.2) and management reviews (clause 9.3).
	ManagementSystemSettings: {
		export: { include: true, set: "management_system_settings", scope: "config", note: "The management review interval and audit frequency in months, and the review due date the overdue alert was last raised for." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	InternalAudit: {
		export: {
			include: true,
			set: "internal_audits",
			scope: "config",
			note: "Each internal audit with its framework and controls in scope, scope and criteria, planned date, lead auditor (a user id or a typed name), independence conflicts and the reason recorded to go ahead, status, summary of results, and who moved it and when.",
		},
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: {
			holds: true,
			export: { set: "internal_audits" },
			erasure: "field-cleared",
			note: "The title, scope, criteria, lead auditor's typed name, override reason and summary are free text that may name a person. A person export includes every audit that names them; erasure clears those fields (the title becomes a neutral one) and keeps the audit.",
		},
	},
	InternalAuditConclusion: {
		export: { include: true, set: "internal_audit_conclusions", scope: "config", note: "Each audit's conclusion on each control in scope, with its note and the finding raised from it." },
		deletion: { kind: "cascade", via: ["audit", "databaseConfig"] },
		person: {
			holds: true,
			export: { set: "internal_audit_conclusions" },
			erasure: "field-cleared",
			note: "The note is free text that may name a person. A person export includes every conclusion whose note names them; erasure clears the note and keeps the conclusion.",
		},
	},
	ManagementReview: {
		export: {
			include: true,
			set: "management_reviews",
			scope: "config",
			note: "Each management review with its period, meeting date, attendees (user ids and typed external names), status, the reviewers' notes, who held and signed it off and when, and the input pack kept at sign-off (counts and ids only).",
		},
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: {
			holds: true,
			export: { set: "management_reviews" },
			erasure: "field-cleared",
			note: "The title, external attendees and the reviewers' notes are free text that may name a person. A person export includes every review that names them; erasure clears those fields and drops the external name, signed-off reviews included, and keeps the review. The input pack holds no free text.",
		},
	},
	ManagementReviewAction: {
		export: { include: true, set: "management_review_actions", scope: "config", note: "Each decision or action a review recorded: its category, description, owner, due date, status and the finding raised from it." },
		deletion: { kind: "cascade", via: ["review", "databaseConfig"] },
		person: {
			holds: true,
			export: { set: "management_review_actions" },
			erasure: "field-cleared",
			note: "The description and owner are free text that may name a person. A person export includes every action that names them; erasure clears those fields and keeps the action.",
		},
	},
	// SHIELD: AI intake — requests to use AI and their decisions.
	AiIntakeRequest: {
		export: {
			include: true,
			set: "ai_intake_requests",
			scope: "config",
			note: "Each request to use an AI tool, model, MCP server, agent or vendor: who asked (a user id), what, why, the kinds of data involved, for whom and how long, and the decision with its risk rating, owner, conditions, expiry or reason, reviewer (a user id) and what it changed (codes).",
		},
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: {
			holds: true,
			export: { set: "ai_intake_requests" },
			erasure: "field-cleared",
			note: "The purpose, use case, users, justification, question and answer, owner, conditions and rejection reason are free text that may name a person. A person export includes every request that names them and every request they made (matched by their account's email); erasure clears the text that names them and keeps the request, its decision and its steps.",
		},
	},
	// SHIELD: Shield360 for Microsoft 365.
	OfficeAddinSession: {
		export: { include: false, reason: "Office add-in sign-ins: the hash of a credential, which an export never carries; the person signs in again." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: ADMINS },
	},
	ContentCheckReport: {
		export: {
			include: true,
			set: "content_check_reports",
			scope: "config",
			note: "Each report that an AI content check got a claim wrong (source type answer_report): the verdict, the verdict the reporter expected, a reason code, the approved sources' ids, the model and who reported it (a user id). No text.",
		},
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Codes and ids only; the reporter is one of Shield360's own users, named by id." },
	},
	AiIntakeEvent: {
		export: {
			include: true,
			set: "ai_intake_events",
			scope: "config",
			note: "Each step of each request: the action, the statuses before and after, the names of the fields set, who (a user id) and when. No free text.",
		},
		deletion: { kind: "cascade", via: ["request", "databaseConfig"] },
		person: { holds: false, reason: "Actions, statuses and field names; the actor is one of Shield360's own users, named by id only." },
	},
	// SHIELD: transports — approved releases of AI artifacts between environments.
	Transport: {
		export: {
			include: true,
			set: "transports",
			scope: "organisation",
			note: "Each transport: its title and description, the source and target environments, each item with the target's state before and after (prompt templates, approved-model lists, policy overrides), the status, who requested, approved, released and rolled it back (user ids), the reasons given, the timestamps and the release log (codes).",
		},
		deletion: { kind: "cascade", via: ["organisation", "project"] },
		person: {
			holds: false,
			reason: "Titles, descriptions and reasons describe changes to prompts, model lists and policy settings, written by the organization's own Shield360 users (named by id). Prompt snapshots are the organization's prompt templates, configuration rather than any monitored person's content.",
		},
	},
	TransportEvent: {
		export: {
			include: true,
			set: "transport_events",
			scope: "organisation",
			note: "Each step of each transport: the action, the statuses before and after, who (a user id) and when. No free text.",
		},
		deletion: { kind: "cascade", via: ["transport"] },
		person: { holds: false, reason: "Actions and statuses; the actor is one of Shield360's own users, named by id only." },
	},
	PromptEnvironmentPin: {
		export: {
			include: true,
			set: "prompt_environment_pins",
			scope: "config",
			note: "The Prompt Hub version each environment serves for a prompt, where a transport pinned one: the prompt's name and id, the version, the transport and who (a user id).",
		},
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Prompt names and versions; the user is one of Shield360's own users, named by id only." },
	},
	// SHIELD: AI system impact assessments (ISO/IEC 42001 A.5.2–A.5.5).
	ImpactAssessment: {
		export: {
			include: true,
			set: "impact_assessments",
			scope: "config",
			note: "Each version of each asset's impact assessment: the asset, version, status, the facts pre-filled from what was observed (counts by team, ids, levels and statuses; never names), the judgments (purpose, context, affected groups, harms, mitigations, residual risk, oversight, societal impact, decision), who started, submitted and approved it (user ids) and when, the next review date and the risks it created.",
		},
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: {
			holds: true,
			export: { set: "impact_assessments" },
			erasure: "field-cleared",
			note: "The purpose, context and every note (including a harm's) are free text that may name a person. A person export includes every assessment whose text names them; erasure clears that text and keeps the assessment, its choices, its facts and its steps. The facts never name anyone: people are counted by team, and teams under three people are counted together.",
		},
	},
	ImpactAssessmentEvent: {
		export: {
			include: true,
			set: "impact_assessment_events",
			scope: "config",
			note: "Each step of each assessment: the action, the statuses before and after, the names of the fields changed, who (a user id) and when. No free text.",
		},
		deletion: { kind: "cascade", via: ["assessment", "databaseConfig"] },
		person: { holds: false, reason: "Actions, statuses and field names; the actor is one of Shield360's own users (an administrator), named by id only." },
	},
	// SHIELD: model testing and oversight.
	ModelValidation: {
		export: { include: true, set: "model_validations", scope: "config", note: "Each test or validation of an AI system: the asset, date, type, validation method, who performed it (free text) and whether independent, scope, methodology, results, material differences, decision, linked finding ids, attachments by reference, the unfair discrimination test's per-group counts and measures, the proxy analysis, the status and who submitted and signed it off (user ids) and when." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "No consumer data: complaints carry only the complaint system's reference, and tests keep group-level counts. The people named are the organization's own staff, by name and function, as the record of who tested or reviewed." },
	},
	// SHIELD: model testing and oversight.
	ModelMonitoringEntry: {
		export: { include: true, set: "model_monitoring_entries", scope: "config", note: "Each drift measurement: the asset, date, variable, population stability index, thresholds, level, bin proportions and notes." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	// SHIELD: model testing and oversight.
	ModelMaterialChange: {
		export: { include: true, set: "model_material_changes", scope: "config", note: "Each material change to an AI system: what changed, when, the description, when revalidation is due and the validation that resolved it." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	// SHIELD: model testing and oversight.
	ModelValidationCadence: {
		export: { include: true, set: "model_validation_cadences", scope: "config", note: "How often each AI system is revalidated, and the environment's default." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	// SHIELD: model testing and oversight.
	ModelComplianceReview: {
		export: { include: true, set: "model_compliance_reviews", scope: "config", note: "Each compliance review: the asset, date, reviewer (free text), laws considered, conclusion, notes and linked finding ids." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "No consumer data: complaints carry only the complaint system's reference, and tests keep group-level counts. The people named are the organization's own staff, by name and function, as the record of who tested or reviewed." },
	},
	// SHIELD: model testing and oversight.
	AiRegulatoryAction: {
		export: { include: true, set: "ai_regulatory_actions", scope: "config", note: "Each regulatory action over an AI system: type, jurisdiction, dates, status, the regulator's reference and a summary." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "No consumer data: complaints carry only the complaint system's reference, and tests keep group-level counts. The people named are the organization's own staff, by name and function, as the record of who tested or reviewed." },
	},
	// SHIELD: model testing and oversight.
	AiConsumerComplaint: {
		export: { include: true, set: "ai_consumer_complaints", scope: "config", note: "Each consumer complaint attributed to an AI system: the complaint system's reference (never the consumer), dates, category, outcome and remediation." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "No consumer data: complaints carry only the complaint system's reference, and tests keep group-level counts. The people named are the organization's own staff, by name and function, as the record of who tested or reviewed." },
	},
	AiRiskSettings: {
		export: { include: true, set: "ai_risk_settings", scope: "config", note: "The score threshold, and which assets were above it at the last scan." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	AiInventoryScan: {
		export: { include: false, reason: "When the new-asset scan last ran: operational state, not the organization's data." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	// SHIELD: inventory lifecycle — asset keys, states, fingerprints and material attributes; no people or machine names.
	AiInventoryObservation: {
		export: { include: true, set: "ai_inventory_lifecycle", scope: "config", note: "Each asset's lifecycle state, accepted baseline and last observation: attributes, fingerprints and dates. Collector device ids, never host or user names." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	AiInventorySnapshot: {
		export: { include: true, set: "ai_inventory_history", scope: "config", note: "The inventory per UTC day: each asset's key, type, name, vendor, state and fingerprint." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	AiInventoryChange: {
		export: { include: true, set: "ai_inventory_history_changes", scope: "config", note: "What was added, removed or changed between consecutive daily snapshots." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	AiInventoryLifecycleSettings: {
		export: { include: true, set: "ai_inventory_lifecycle_settings", scope: "organisation" },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	CollectorInstallKey: {
		export: { include: true, set: "collector_install_keys", scope: "config", note: "Not the key hash." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	// SHIELD: one-time browser connection codes, dead ten minutes after creation.
	CollectorConnectCode: {
		export: { include: false, reason: "Short-lived, single-use connection credentials." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	// SHIELD: hosted AI proxy keys.
	ProxyKey: {
		export: { include: false, reason: "Credentials for the hosted AI proxy (only their hashes are stored); they are revoked, not exported." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "A key's name and the administrator who made it; nothing about a monitored person." },
	},
	CollectorDevice: {
		export: { include: true, set: "collector_devices", scope: "config", note: "Not the token hash." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: {
			holds: true,
			export: { set: "collector_devices" },
			erasure: "field-cleared",
			note: "A machine records the OS account it was enrolled from. Erasure clears that account name; the machine stays enrolled, since it may serve other people.",
		},
	},
	TelemetrySource: {
		export: { include: true, set: "telemetry_sources", scope: "project", note: "Settings redacted; secret reference reported only as present." },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	TelemetrySourceBinding: {
		export: { include: true, set: "telemetry_source_bindings", scope: "project" },
		deletion: { kind: "cascade", via: ["project"] },
		person: noPerson,
	},
	OpenGround: {
		export: { include: true, set: "openground", scope: "config", note: "Model comparisons kept in PostgreSQL before the move to ClickHouse; request and response JSON redacted." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Model comparisons run by administrators." },
	},
	APIKeys: {
		export: { include: true, set: "api_keys", scope: "config", note: "Name and preview; never the key or its hash." },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	ClickhouseMigrations: {
		export: { include: false, reason: "Which schema migrations have run against a ClickHouse database: internal bookkeeping, no customer data." },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	EvaluationConfigs: {
		export: { include: true, set: "evaluation_configs", scope: "config", note: "meta redacted; vaultId is a reference, not a value." },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	PricingConfigs: {
		export: { include: true, set: "pricing_configs", scope: "config", note: "meta redacted." },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	// SHIELD: compute cost — a project's own rate and bill project per cluster.
	ComputeClusterRate: {
		export: { include: true, set: "compute_cluster_rates", scope: "config" },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	Subscription: {
		export: { include: true, set: "subscriptions", scope: "config" },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	SubscriptionSeat: {
		export: { include: true, set: "subscriptions", scope: "nested", note: "Inside each subscription." },
		deletion: { kind: "cascade", via: ["subscription"] },
		person: {
			holds: true,
			export: { set: "subscription_seats" },
			erasure: "deleted",
			note: "A seat names the person holding it. Erasure removes the seat; the subscription and the seats purchased stay.",
		},
	},
	SubscriptionCharge: {
		export: { include: true, set: "subscriptions", scope: "nested", note: "Inside each subscription." },
		deletion: { kind: "cascade", via: ["subscription"] },
		person: noPerson,
	},
	ExternalSecretStore: {
		export: { include: true, set: "external_secret_stores", scope: "config", note: "Settings redacted; credentials reported only as present." },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	AgentIdentity: {
		export: { include: true, set: "agent_identities", scope: "config", note: "Never the token hash or prefix." },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	ToolResource: {
		export: { include: true, set: "tool_resources", scope: "config", note: "Settings redacted; credentials reported only as present." },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	AgentGrant: {
		export: { include: true, set: "agent_grants", scope: "config" },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	// SHIELD: per-person OAuth — people's own tokens at upstream services.
	GatewayUserConnection: {
		export: { include: false, reason: "People's own OAuth tokens at upstream services; an export never carries a credential." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: gateway workspaces — tool patterns, agent ids, instructions and prompt templates; no credentials.
	GatewayWorkspace: {
		export: { include: true, set: "gateway_workspaces", scope: "config" },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	// SHIELD: Copilot integration — OAuth for agents, and approvals for gateway calls.
	AgentOAuthToken: {
		export: { include: false, reason: "Hashes of short-lived OAuth codes and tokens issued to agents." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "An agent id and, for a person's token, one of Shield360's own users by id." },
	},
	GatewayApprovalRule: {
		export: { include: true, set: "gateway_approval_rules", scope: "config" },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	GatewayApproval: {
		export: {
			include: true,
			set: "gateway_approvals",
			scope: "config",
			note: "Each gateway tool call that waited for a person: the agent, the tool, argument names with clipped values masked for sensitive data, the decision, who decided (a user id), how and when.",
		},
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Argument values are clipped and masked for personal and secret data before they are kept; the people named are Shield360's own users, by id." },
	},
	// SHIELD: Shield Protect — the enforcement mode, action policies, the action
	// ledger (names, codes and keyed digests; never arguments or results) and
	// its limit reservations.
	GatewayProtectSettings: {
		export: { include: true, set: "gateway_protect_settings", scope: "config" },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: ADMINS },
	},
	AgentActionPolicy: {
		export: { include: true, set: "agent_action_policies", scope: "config", note: "Each policy: tool patterns, agents, conditions on argument paths with literal values, effect and limits." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	GatewayAction: {
		export: { include: true, set: "gateway_actions", scope: "config", note: "Each tool call the gateway decided: agent, tool, action, outcome, reason codes, policy version, approval and a keyed digest of the arguments — never the arguments, results or a raw error." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Agents and the members who reconciled an outcome, by id." },
	},
	GatewayActionReservation: {
		export: { include: false, reason: "Amounts reserved against a policy limit for one action; the action row carries the decision." },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	// SHIELD: agent data gateway — the dictionary, authorization objects and
	// access records (field names and counts, never a row or filter value).
	DataDictionaryTable: {
		export: { include: true, set: "data_dictionary", scope: "config", note: "Table and column names, data classes, owners and descriptions; never a row." },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	DataAuthorization: {
		export: { include: true, set: "data_authorizations", scope: "config" },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	DataAccessRecord: {
		export: { include: true, set: "data_access_records", scope: "config", note: "Who read which fields for which purpose, and how many rows; never a value." },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	// SHIELD: data classification catalog — owners and sensitivity the organisation set.
	DataClassification: {
		export: { include: true, set: "data_classifications", scope: "organisation", note: "Each data class or sensitive-data kind's owner, sensitivity and description; never a value of the data." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Owners are free text the organization's administrators typed; the editor is a user id. " + ADMINS },
	},
	// SHIELD: dataset registry — datasets that train, evaluate or ground AI
	// systems, their links to AI inventory assets, and their steps. Never the
	// data itself.
	AiDataset: {
		export: { include: true, set: "ai_datasets", scope: "config", note: "Each dataset's purpose, owner (a user id), provenance, license, legal basis, classes, quality and bias examination, retention, version, hash, location reference, links and approval." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: {
			holds: true,
			export: { set: "ai_datasets" },
			erasure: "field-cleared",
			note: "The description, origin, collection method, license, legal notes, preparation, retention and privacy notice are free text that may name a person. A person export includes every dataset whose text names them; erasure clears that text and keeps the dataset, its links and its steps.",
		},
	},
	AiDatasetSystem: {
		export: { include: true, set: "ai_datasets", scope: "nested", note: "The AI inventory assets each dataset feeds, by key and name." },
		deletion: { kind: "cascade", via: ["dataset"] },
		person: { holds: false, reason: "An AI system's key and name." },
	},
	AiDatasetEvent: {
		export: { include: true, set: "ai_datasets", scope: "nested", note: "Each step of a dataset: the action, statuses, the names of the fields changed and who acted (a user id)." },
		deletion: { kind: "cascade", via: ["dataset"] },
		person: { holds: false, reason: "Statuses and field names; the people named are Shield360's own users, by id. " + ADMINS },
	},
	// SHIELD: third-party vendor oversight — vendor records per environment and
	// the organisation's vendor procurement standard. Documents are references.
	AiVendor: {
		export: {
			include: true,
			set: "ai_vendors",
			scope: "config",
			note: "Each vendor's key, name, category, services, the AI systems it supplies or operates, contract dates and terms, due diligence (questionnaire, assurance reports, model documentation, validation evidence, insurance), risk rating and reason, review cadence and dates, linked finding ids and document references.",
		},
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Vendor organizations, contract terms and references the organization's administrators typed; the relationship owner is free text about the organization's own staff, and editors are user ids. " + ADMINS },
	},
	VendorProcurementStandard: {
		export: { include: true, set: "vendor_procurement_standards", scope: "organisation", note: "Every version of the vendor procurement standard: its required checks, scope, limits, summary, document reference, effective date, and who drafted and approved it (user ids)." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "The organization's policy; the people named are Shield360's own users, by id. " + ADMINS },
	},
	// SHIELD: NAIC Exhibit D — each dataset's data element tags and data dictionary.
	AiDatasetElement: {
		export: { include: true, set: "ai_datasets", scope: "nested", note: "Each NAIC data element type a dataset holds: the AI system, how the model uses it, its internal source, third-party vendor and lines of business." },
		deletion: { kind: "cascade", via: ["dataset"] },
		person: { holds: false, reason: "Data element types, uses, sources and vendor names describing a dataset; not about a monitored person." },
	},
	AiDatasetField: {
		export: { include: true, set: "ai_datasets", scope: "nested", note: "Each dataset's data dictionary: field names, descriptions, types, sources, NAIC element types and whether each is sensitive; never a value." },
		deletion: { kind: "cascade", via: ["dataset"] },
		person: { holds: false, reason: "Field names and descriptions of a dataset's columns; never a value of the data." },
	},
	// SHIELD: agent authorization — profiles, the decision log, elevation
	// requests and access reviews. People appear as the user ids of the
	// organisation's own members (owners, approvers, reviewers, the member an
	// agent acted for); a person Shield360 does not know only as a one-way
	// reference. Never a token, an argument or a prompt.
	AgentAuthorizationProfile: {
		export: { include: true, set: "agent_authorization_profiles", scope: "config", note: "Each agent's owner (a user id), purpose, risk, models, destinations, spend limits, run contexts, review interval and kill switch." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	AgentAuthorizationDecision: {
		export: { include: true, set: "agent_authorization_decisions", scope: "config", note: "Each decision: agent, enforcement point, what was asked for, outcome, reason code, policy version, and the member it acted for (a user id) or a one-way reference." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: inbound agents — the receiver policy (no person) and the inbound
	// decision log: other organisations' agents and operators, and a pairwise
	// id per person that cannot be linked back to anyone here.
	InboundAgentPolicy: {
		export: { include: true, set: "inbound_agent_policies", scope: "config", note: "Each environment's receiver policy: mode, what it requires, the allowed operators, and who last changed it (a user id)." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: agent request signing — the signer name and the agents' public keys (no person).
	AgentSigner: {
		export: { include: true, set: "agent_signers", scope: "config", note: "Each environment's request-signing name (the host of its key directory) and who last changed it (a user id)." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	AgentSigningKey: {
		export: { include: true, set: "agent_signing_keys", scope: "config", note: "The public keys the environment's agents sign requests with: thumbprint, public key, the agent host's label, the directory signature's window, when last seen, and when and by whom (a user id) it was revoked. Never a private key." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: runtime protection (RASP).
	RaspSetting: {
		export: { include: true, set: "rasp_settings", scope: "config", note: "Each app's runtime protection settings: on or off, the kill switch, modes per attack type, allow-lists (commands, hosts, directories), whether snippets are sent, and who last changed them (a user id)." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: virtual patching — protections the Known CVEs screen switched on.
	VirtualPatchProtection: {
		export: { include: true, set: "virtual_patch_protections", scope: "config", note: "Virtual patches switched on from Known CVEs: the advisory, the app, the layer (Edge or SDK), the mode, the setting before, when it was retired and why, and who switched it on (a user id)." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: virtual patching — effectiveness: attempts per protection and day.
	// SHIELD: virtual patching — verification verdicts per protection.
	VirtualPatchVerification: {
		export: { include: true, set: "virtual_patch_verifications", scope: "config", note: "Whether each protection's patch recorded a safe rendition of its own exploit: the advisory, the app, the layer, the verdict and why, the hash of the rules proven, the run, when, and per sample the request line, status and the rule it was recorded under." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: security journey — dismissals, assignments and comments on recommendations.
	SecurityJourneyItem: {
		export: { include: true, set: "security_journey_items", scope: "config", note: "People's decisions on each security journey recommendation: the recommendation, when it was dismissed, the reason and by whom (a user id), and who it is assigned to (a user id), when and by whom." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	SecurityJourneyComment: {
		export: { include: true, set: "security_journey_comments", scope: "config", note: "Comments on security journey recommendations: the recommendation, the text, its author (a user id and name) and, for a monitoring provider's staff member, the provider, and when." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	VirtualPatchProtectionStat: {
		export: { include: true, set: "virtual_patch_protection_stats", scope: "config", note: "Attempts each Known CVEs protection saw per day: the advisory, the app, the layer, how many were monitored and blocked, and at Edge how many distinct clients (a number, never an address)." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: virtual patching — patches drafted on Known CVEs.
	VirtualPatchDraft: {
		export: { include: true, set: "virtual_patch_drafts", scope: "config", note: "Virtual patches drafted on Known CVEs: the advisory, the model's notes, rules and answer, the test results, the status, and who drafted and decided it (user ids). The pasted PoC request is never stored." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: virtual patching, OS layer — the controller's runtime containment per host or workload.
	ContainmentPolicy: {
		export: { include: true, set: "containment_policies", scope: "config", note: "Runtime containment per host or workload: the mode, the learning period, the allowed and learned programs, write paths and addresses, what its controller last reported, and who switched it on (a user id)." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: RASP environment defaults.
	RaspEnvironmentDefaults: {
		export: { include: true, set: "rasp_environment_defaults", scope: "config", note: "The environment's runtime protection defaults every following app gets: the default mode, modes per attack type, passive IAST, and who last changed them (a user id)." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: RASP decision queue — reviewers' decisions on what monitor mode reported.
	RaspQueueDecision: {
		export: { include: true, set: "rasp_queue_decisions", scope: "config", note: "Each decision on runtime protection reports: the app, attack type, rule and route, what was decided (block, route patch, allow entry, dismiss, snooze), what it changed in the settings, a masked note, and who decided or undid it (user ids)." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: runtime protection — an environment's custom rules.
	RaspCustomRule: {
		export: { include: true, set: "rasp_custom_rules", scope: "config", note: "Each environment's custom runtime protection rules: name, expression, action (block, alert or monitor), whether enabled, the apps it applies to, its order, and who last changed them (a user id)." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: collector protection — collector rules and decoy credential settings.
	CollectorProtection: {
		export: { include: true, set: "collector_protection", scope: "config", note: "Each environment's collector rules (name, context, expression, action, whether enabled) and decoy credential settings (on or off, the locations chosen), and who last changed them (a user id). Never a decoy value: those are derived per device when sent." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: passive IAST.
	RaspVulnerabilityStatus: {
		export: { include: true, set: "rasp_vulnerability_statuses", scope: "config", note: "The status a team set on each vulnerability runtime protection reported (open, fixed, accepted risk), by fingerprint, with an optional note and who last changed it (a user id); never an input value." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: RASP learning mode.
	RaspLearningSuggestion: {
		export: { include: true, set: "rasp_learning_suggestions", scope: "config", note: "What runtime protection's learning mode suggested from stored reports (an allow entry, a custom rule or a block mode): the app, attack type, rule and route, the proposal, the evidence (counts, days, first and last seen, methods, sinks, hosts; never an input value), whether it was accepted or dismissed, and who decided (a user id)." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	RaspLearningSettings: {
		export: { include: true, set: "rasp_learning_settings", scope: "config", note: "Each environment's learning-mode thresholds (on or off, window, minimum reports and days), when it last ran, and who last changed them (a user id)." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: behavior profiles.
	RaspBehaviorProfile: {
		export: { include: true, set: "rasp_behavior_profiles", scope: "config", note: "Each app's behavior profile settings (mode, learning and relearn windows, block categories), where it is in learning, the app version last reported, and who last changed them (a user id)." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	RaspBehaviorObservation: {
		export: { include: true, set: "rasp_behavior_observations", scope: "config", note: "The masked shapes each app's SDK observed at its sinks (route, category, shape, count, first and last seen, first version); never an argument, value or query." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: durable ingest — telemetry batches waiting for ClickHouse.
	IngestSpool: {
		export: { include: false, reason: "Telemetry batches waiting to be written to the environment's ClickHouse (minutes at most); the environment's telemetry is exported from ClickHouse, where these rows end up." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	RaspBehaviorEntry: {
		export: { include: true, set: "rasp_behavior_entries", scope: "config", note: "Each app's behavior profile, deny list and items to review: route, category, masked shape, status, how it got there, and who added it (a user id)." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: behavior engine.
	BehaviorSettings: {
		export: { include: true, set: "behavior_settings", scope: "organisation", note: "Whether the behavior engine watches the organization's apps, the severity that alerts, the cooldown, the sensitivity and the prediction horizon, and who last changed them (a user id)." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: ADMINS },
	},
	BehaviorFinding: {
		export: { include: true, set: "behavior_findings", scope: "config", note: "What the behavior engine found unusual or predicted per app and signal: kind, severity, status, the value, the baseline and recent values, a masked log template, the change it was linked to, and who last triaged it (a user id). Never a raw log body." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Names apps (service names), signals and masked log templates; personal data in a template is masked before it is stored." },
	},
	// SHIELD: email safety.
	EmailSafetySettings: {
		export: { include: false, reason: "Switches and domain lists for the email checks; re-entered in a minute and holding nothing about mail." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: ADMINS },
	},
	EmailThreat: {
		export: { include: false, reason: "Operational security records of suspicious and reported emails: verdicts, reasons and hashed people, with no body." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Senders, recipients and message ids are keyed hashes; the subject and sender are kept only encrypted and only when the organization opts in." },
	},
	EmailSenderSeen: {
		export: { include: false, reason: "Keyed hashes of senders with counts, for the first-time-sender check." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "A keyed hash of a sender's address and counts; not reversible without the deployment key." },
	},
	// SHIELD: email connectors.
	EmailConnector: {
		export: { include: false, reason: "A mail connector's configuration; its credentials are sealed and are re-granted, not exported." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "A tenant id or Workspace domain, a mode and health codes; credentials are encrypted and name no monitored person." },
	},
	EmailConnectorMailbox: {
		export: { include: false, reason: "The mailboxes a connector watches, as keyed hashes and provider ids, for subscriptions and billing." },
		deletion: { kind: "cascade", via: ["connector"] },
		person: { holds: false, reason: "The mailbox is a keyed hash; the address is kept only encrypted, to call the provider's API as that user." },
	},
	EmailConnectorQueue: {
		export: { include: false, reason: "Message ids waiting to be judged; removed within three days." },
		deletion: { kind: "cascade", via: ["connector"] },
		person: { holds: false, reason: "Provider message ids only." },
	},
	// SHIELD: Shield360 Edge.
	EdgeEnrollmentToken: {
		export: { include: false, reason: "Credentials Edge instances enroll with (only their hashes are stored); they are revoked, not exported." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	EdgeInstance: {
		export: { include: true, set: "edge_instances", scope: "config", note: "Each enrolled Edge instance: name, version, route names, health, counters and when it last reported; never a credential." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Reverse proxies the customer runs; nothing about a monitored person." },
	},
	EdgeFlaggedClient: {
		export: { include: false, reason: "Short-lived security marks that expire with the decoy lifetime, at most a week." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Addresses of clients that touched a decoy, not people the collector reports on." },
	},
	// SHIELD: content capture — the encrypted credential store.
	CapturedCredential: {
		export: { include: false, reason: "Live credentials captured from requests, kept encrypted for at most 30 days and readable only through the audited reveal; never exported." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Credentials found in requests to the customer's own apps, keyed by fingerprint; nothing about a monitored person." },
	},
	EdgeSettings: {
		export: { include: true, set: "edge_settings", scope: "config", note: "The per-key AI budget Edge instances enforce, and who last changed it (a user id)." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: Edge firewall — the console's TCP/UDP listeners for the environment's Edge instances.
	EdgeFirewallSettings: {
		export: { include: false, reason: "Listener settings (ports, upstream addresses, rules), set again in the console; port rules are exported with the security rules." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: Edge network firewall — security-group style rules and address groups for the environment's Edge instances.
	EdgeNetworkFirewallSettings: {
		export: { include: false, reason: "Firewall rules and address groups, set again in the console; port rules are exported with the security rules." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: dynamic honeypots — the switch, mode and crumb secret for the environment's Edge instances.
	EdgeHoneypotSettings: {
		export: { include: false, reason: "A switch, a mode and a secret (never exported); set again in the console." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: crawler handling — crawler categories and route content for the environment's Edge instances.
	EdgeCrawlerSettings: {
		export: { include: false, reason: "Crawler categories and route settings, set again in the console." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: crawler handling — operators' published crawler IP ranges.
	CrawlerRangeSet: {
		export: { include: false, reason: "Public IP ranges published by crawler operators; not organization data." },
		deletion: { kind: "retained", reason: "Global: belongs to no organization." },
		person: { holds: false, reason: "Public IP ranges; nothing about a person." },
	},
	// SHIELD: protection triangle — the key Edge and the apps sign their shared headers with.
	EdgeContextKey: {
		export: { include: false, reason: "A signing key (never exported); a new one is created on first use." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "A key; nothing about a person." },
	},
	// SHIELD: marketplace metering — Edge instance-hours and bytes of marketplace installs.
	EdgeUsageHour: {
		export: { include: false, reason: "Hourly usage counts already reported to the cloud marketplace bill; billing records are kept by the marketplace." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Counts per Edge instance and hour; nothing about a person." },
	},
	InboundAgentDecision: {
		export: { include: true, set: "inbound_agent_decisions", scope: "config", note: "Each check of a calling agent's passport: status, decision, reason, the agent and its operator, a pairwise person id, scopes and route; never a passport, header or body." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Agents and operators of other organizations; a person behind an agent only by a pairwise id their own operator issued, which Shield360 cannot link to anyone." },
	},
	AgentElevationRequest: {
		export: { include: true, set: "agent_elevation_requests", scope: "config", note: "Each request for a missing scope: what, why, for how long, who was accountable and who decided (user ids)." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: agent mandates — people's authority for an agent to pay for them
	// (the grantor and decider as user ids) and each payment under it: amount,
	// currency, payee and the merchant's order reference. Never card numbers,
	// account details or proofs.
	AgentMandate: {
		export: { include: true, set: "agent_mandates", scope: "config", note: "Each mandate: the agent, the grantor (a user id), purpose, currency, limits, payees, expiry and revocation." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: agent model keys.
	AgentModelKey: {
		export: { include: true, set: "agent_model_keys", scope: "config", note: "Each key an agent calls AI providers with through Edge: its agent, name, providers, models, model mapping, budget, requests a minute, expiry, last use and revocation (who, a user id, and why). Never the key or its hash." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: trusted device keys (cli/internal/edge/devices.go).
	EdgeDevice: {
		export: { include: true, set: "edge_devices", scope: "config", note: "Each device an app registered for Edge to trust: its public key, label, the app's pseudonymous user id, scope, trust level, requests a minute, expiry, revocation and last use. Only public keys exist." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "The app's own end users, by a pseudonymous id the app chose; never an email or a name, and not people the collector reports on." },
	},
	// SHIELD: trusted device keys — kiosk pairings, 10 minutes each.
	EdgeDevicePairing: {
		export: { include: false, reason: "Short-lived, single-use pairing requests: a kiosk's public key and an HMAC of its code, kept an hour at most." },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	// SHIELD: the kill switch's signed record.
	AgentKillRecord: {
		export: { include: true, set: "agent_kill_records", scope: "config", note: "Every stop and restart of an agent: the agent, the action, its trigger, the reason, who (a user id, or none for an automatic stop), what was revoked, and the chain hash and signed JWS an examiner verifies." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: agent Blueprints.
	AgentBlueprint: {
		export: { include: true, set: "agent_blueprints", scope: "config", note: "Each version of an agent's approved design: models, tools, tables, hosts and monthly spend, its status and note, and who drafted and approved it (user ids)." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	AgentMandatePayment: {
		export: { include: true, set: "agent_mandate_payments", scope: "config", note: "Each payment an agent asked to make under a mandate: amount, currency, payee, reference, status and who decided (a user id)." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: agent passports.
	AgentPassport: {
		export: { include: false, reason: "Ids of passports issued to agents (with the member and mandate behind each, for the online check), kept about an hour past their five-minute life; their decisions are in the decision log." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	AgentAccessReview: {
		export: { include: true, set: "agent_access_reviews", scope: "config", note: "Each access review: the reviewer (a user id), the unused-access suggestions, what was removed and the attestation." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	AuditEvent: {
		export: { include: true, set: "audit_log", scope: "organisation", note: "Events of the organization or any of its configs." },
		deletion: { kind: "explicit", note: "Purged through the audit trigger's switch." },
		person: {
			holds: true,
			export: { reason: "Evidence of what administrators did, exported with the organization." },
			erasure: "retained",
			note: "Append-only compliance evidence; an event may name the person as its target, including the record of the erasure itself.",
		},
	},
	LegalHold: {
		export: { include: true, set: "legal_holds", scope: "organisation" },
		deletion: {
			kind: "retained",
			reason: "The database refuses to delete a hold. Released holds lose the people they named and their notes; an active hold stops the deletion.",
		},
		person: {
			holds: true,
			export: { reason: "Exported with the organization; a hold is the legal team's record, not the person's data." },
			erasure: "retained",
			note: "Erasure is refused while an active hold names the person.",
		},
	},
	// SHIELD: eDiscovery — cases built on legal holds. The legal team's work
	// product: references to held records by key, never the records.
	EdiscoveryCase: {
		export: {
			include: true,
			set: "ediscovery_cases",
			scope: "organisation",
			note: "Each case: its name, matter, notes, status, its own tags, who opened and closed it (user ids), why it was closed and when.",
		},
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "A legal matter as the organization's own Shield360 users describe it; the people a matter concerns are named in its legal holds." },
	},
	EdiscoveryCaseMember: {
		export: { include: true, set: "ediscovery_case_members", scope: "organisation", note: "Who works on each case (user ids), their role and who added them." },
		deletion: { kind: "cascade", via: ["case"] },
		person: { holds: false, reason: ADMINS },
	},
	EdiscoveryCaseHold: {
		export: { include: true, set: "ediscovery_case_holds", scope: "organisation", note: "Which legal hold each case owns, who linked it (a user id) and when." },
		deletion: { kind: "cascade", via: ["case"] },
		person: { holds: false, reason: "Ids of cases and holds." },
	},
	EdiscoverySearch: {
		export: {
			include: true,
			set: "ediscovery_searches",
			scope: "organisation",
			note: "Each search run in a case: the criteria (keywords, people and computers, period, sources, sensitive data types), the hit counts, who ran it (a user id) and when.",
		},
		deletion: { kind: "cascade", via: ["case"] },
		person: {
			holds: true,
			export: { reason: "Exported with the organization; a search is the legal team's record, not the person's data." },
			erasure: "retained",
			note: "Criteria may name a custodian. Kept with the case as evidence of how review sets were built, as legal holds are.",
		},
	},
	EdiscoveryReviewSet: {
		export: { include: true, set: "ediscovery_review_sets", scope: "organisation", note: "Each review set: its case, name, who started it (a user id) and when." },
		deletion: { kind: "cascade", via: ["case"] },
		person: { holds: false, reason: "Names of review sets." },
	},
	EdiscoveryReviewItem: {
		export: {
			include: true,
			set: "ediscovery_review_items",
			scope: "organisation",
			note: "Each item: the hold, source and key of the held record it points at (never the record), when it occurred, the tags and note, and who reviewed it (a user id) and when.",
		},
		deletion: { kind: "cascade", via: ["reviewSet"] },
		person: {
			holds: true,
			export: { reason: "Exported with the organization; review is the legal team's work product." },
			erasure: "retained",
			note: "Points at held records by key; a reviewer's note may name the custodian. The records themselves follow their legal hold.",
		},
	},
	EdiscoveryExport: {
		export: {
			include: true,
			set: "ediscovery_exports",
			scope: "organisation",
			note: "Each export of a review set: who (a user id), when, how many items, the SHA-256 and size of every file and of the manifest, and the manifest before it.",
		},
		deletion: { kind: "cascade", via: ["reviewSet"] },
		person: { holds: false, reason: "Hashes, counts and user ids." },
	},

	// SHIELD: alerts. Operational configuration and history, rebuilt from
	// telemetry; none of it names a monitored person.
	AlertChannel: {
		export: { include: false, reason: "Where alerts are sent; each holds an encrypted destination the export must not carry." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	AlertChatConnection: {
		export: { include: false, reason: "A connected chat workspace; it holds the app's encrypted bot token, which the export must not carry." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	AlertConnectCode: {
		export: { include: false, reason: "A short-lived, single-use code for linking a Teams team; only its hash is stored." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	AlertRule: {
		export: { include: false, reason: "Alert thresholds: operational settings, not the organization's data." },
		deletion: { kind: "cascade", via: ["organisation", "project"] },
		person: noPerson,
	},
	// SHIELD: alert silences.
	AlertMaintenanceWindow: {
		export: { include: false, reason: "When alert notifications are held back: operational settings, not the organization's data." },
		deletion: { kind: "cascade", via: ["organisation", "project"] },
		person: { holds: false, reason: ADMINS },
	},
	AlertEvent: {
		export: { include: false, reason: "Alert history is derived from telemetry the export already contains, and expires after 90 days." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Alerts carry counts, tool and model names; rules never put a person's name in one." },
	},
	AlertDelivery: {
		export: { include: false, reason: "Delivery attempts of alerts; kept 30 days to answer whether one was sent." },
		deletion: { kind: "cascade", via: ["alertEvent", "channel"] },
		person: noPerson,
	},
	// SHIELD: incidents and on-call. Operational history and paging
	// configuration, derived from alerts; none of it names a monitored person.
	Incident: {
		export: { include: false, reason: "Incident history is derived from alerts, which the export leaves out for the same reason; it ages out with them." },
		deletion: { kind: "cascade", via: ["organisation", "project"] },
		person: { holds: false, reason: ADMINS },
	},
	IncidentAlert: {
		export: { include: false, reason: "Which alerts an incident gathered: ids only." },
		deletion: { kind: "cascade", via: ["incident"] },
		person: noPerson,
	},
	IncidentEvent: {
		export: { include: false, reason: "An incident's timeline: who acknowledged, resolved or added notes, as operational history." },
		deletion: { kind: "cascade", via: ["incident"] },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: incident memory — how resolved incidents were fixed, for later investigations.
	IncidentResolution: {
		export: { include: false, reason: "How past incidents were fixed (a fix kind, and a note only when free text is kept), as operational history; ages out after a year." },
		deletion: { kind: "cascade", via: ["organisation", "project"] },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: problems — signals of one fault grouped over the service map.
	Problem: {
		export: { include: false, reason: "Problems are derived from alerts, findings and traces (service names, counts, error types), as operational history; the export leaves alerts out for the same reason." },
		deletion: { kind: "cascade", via: ["organisation", "project"] },
		person: { holds: false, reason: "Names services, dependencies and error types; error messages are kept only when free text is kept, and never name a monitored person by design." },
	},
	// SHIELD: automation workflows — what runs when a problem, SLO burn, alert or security event happens.
	AutomationWorkflow: {
		export: { include: false, reason: "Triggers, conditions and steps naming channel ids: operational settings, like alert rules." },
		deletion: { kind: "cascade", via: ["organisation", "project"] },
		person: { holds: false, reason: ADMINS },
	},
	AutomationRun: {
		export: { include: false, reason: "Run history derived from alerts and problems (their titles, kinds and severities) with each step's outcome code; the export leaves alerts out for the same reason." },
		deletion: { kind: "cascade", via: ["workflow", "organisation"] },
		person: { holds: false, reason: "An alert's or problem's title, which by contract never names a monitored person, and the email of the administrator who approved a step." },
	},
	EscalationPolicy: {
		export: { include: false, reason: "Who is paged for incidents: operational settings, not the organization's data." },
		deletion: { kind: "cascade", via: ["organisation", "project"] },
		person: { holds: false, reason: ADMINS },
	},
	OnCallSchedule: {
		export: { include: false, reason: "On-call rotations: operational settings, not the organization's data." },
		deletion: { kind: "cascade", via: ["organisation", "project"] },
		person: { holds: false, reason: ADMINS },
	},
	OnCallOverride: {
		export: { include: false, reason: "Who covers an on-call schedule for a while: operational settings." },
		deletion: { kind: "cascade", via: ["schedule"] },
		person: { holds: false, reason: ADMINS },
	},
	IncidentPage: {
		export: { include: false, reason: "Paging attempts by email; kept 30 days to answer whether one was sent." },
		deletion: { kind: "cascade", via: ["incident"] },
		person: { holds: false, reason: ADMINS },
	},
	IncidentActionToken: {
		export: { include: false, reason: "Single-use acknowledge and resolve links; only a hash of each is stored, and they expire within a day." },
		deletion: { kind: "cascade", via: ["incident"] },
		person: noPerson,
	},
	// SHIELD: uptime monitoring. Checks of the organisation's own public addresses.
	UptimeMonitor: {
		export: { include: false, reason: "What to check and how often: operational settings, like alert rules." },
		deletion: { kind: "cascade", via: ["organisation", "project"] },
		person: { holds: false, reason: ADMINS },
	},
	UptimeCheck: {
		export: { include: false, reason: "Check results (status code, response time, a reason code): operational history kept 14 days." },
		deletion: { kind: "cascade", via: ["monitor"] },
		person: noPerson,
	},
	UptimeDay: {
		export: { include: false, reason: "Daily check totals for uptime over months: counts only." },
		deletion: { kind: "cascade", via: ["monitor"] },
		person: noPerson,
	},
	// SHIELD: service level objectives. An app's target and the counts behind its error budget.
	ServiceLevelObjective: {
		export: { include: false, reason: "What an app promises (indicator, target, window) and its last computed budget: operational settings, like alert rules." },
		deletion: { kind: "cascade", via: ["organisation", "project"] },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: external APIs. An admin's price per call for a paid API host.
	ExternalApiPrice: {
		export: { include: false, reason: "A price per call for a third-party API host, used to estimate its cost: an operational setting, like compute rates." },
		deletion: { kind: "cascade", via: ["organisation", "project"] },
		person: { holds: false, reason: ADMINS },
	},
	SloHour: {
		export: { include: false, reason: "Good and total requests per hour for an SLO: counts only, re-read from telemetry." },
		deletion: { kind: "cascade", via: ["slo"] },
		person: noPerson,
	},
	// SHIELD: error tracking. Grouped from telemetry the export already contains.
	ErrorIssue: {
		export: { include: false, reason: "Issues are grouped from exceptions and error logs in telemetry; only normalised messages and code locations are kept." },
		deletion: { kind: "cascade", via: ["organisation", "project"] },
		person: { holds: false, reason: "Messages are normalised: numbers, ids, emails and quoted values are replaced before an issue is stored; resolvers are Shield360's own users." },
	},
	ErrorIssueScan: {
		export: { include: false, reason: "How far the issue scanner has read a data source: a timestamp." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	// SHIELD: activity provenance — whether the organisation records it.
	ProvenanceSetting: {
		export: { include: true, set: "provenance_setting", scope: "organisation", note: "Whether the organization records activity provenance, and who last chose." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	// SHIELD: adoption & ROI — the time-saved assumptions.
	AdoptionRoiSettings: {
		export: { include: true, set: "adoption_roi_settings", scope: "organisation", note: "Minutes each kind of AI-assisted work is assumed to save, as an administrator set them." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	// SHIELD: the AI analyst.
	AnalystSettings: {
		export: { include: true, set: "analyst_settings", scope: "organisation", note: "Whether the analyst runs, the severity it investigates, its budgets and cap, and pseudonymization." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	AnalystRun: {
		export: { include: true, set: "analyst_runs", scope: "organisation", note: "Each AI analyst run: what it was about, the model, tokens, cost and outcome. Never the prompt." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Runs record counts and kinds of their inputs, never names or text." },
	},
	AnalystInvestigation: {
		export: { include: false, reason: "The queue of alert investigations: operational state; what they found is in analyst_findings." },
		deletion: { kind: "cascade", via: ["organisation", "alertEvent"] },
		person: noPerson,
	},
	// SHIELD: AI investigator — its work on each case.
	AnalystCaseInvestigation: {
		export: { include: true, set: "analyst_case_investigations", scope: "config", note: "Each case's AI investigation: its status, trigger, what the person running it asked, and the evidence it proposed. What it found is in analyst_findings." },
		deletion: { kind: "cascade", via: ["organisation", "databaseConfig", "case"] },
		person: { holds: false, reason: "Runs by Shield360's own users, under a user id; a question naming an erased person is replaced on erasure (lib/platform/cases/people.ts)." },
	},
	// SHIELD: Investigate an issue — questions people asked and what the analyst found.
	IssueInvestigation: {
		export: { include: true, set: "issue_investigations", scope: "config", note: "Each issue investigation: the question (credential shapes redacted), its scope, whether it is shared, and the masked aggregates its tools read (cache)." },
		deletion: { kind: "cascade", via: ["organisation", "databaseConfig"] },
		person: { holds: false, reason: "Asked by Shield360's own users, under a user id. The cache holds masked aggregates; people in spend are never cached." },
	},
	IssueInvestigationTurn: {
		export: { include: true, set: "issue_investigation_turns", scope: "config", note: "Each question of an issue investigation: its progress, answer, evidence (what was read, with links) and which sources could be read." },
		deletion: { kind: "cascade", via: ["investigation"] },
		person: { holds: false, reason: "Answers name people only by alias when the organization pseudonymizes; the question is the asker's own text." },
	},
	// SHIELD: AI attack story — each case's attack story.
	AnalystAttackStory: {
		export: { include: true, set: "analyst_attack_stories", scope: "config", note: "Each case's attack story: its status, trigger and window, the steps with their evidence refs, MITRE ids and estimated costs. Client addresses are masked to their network; the followed client is kept encrypted and is not exported." },
		deletion: { kind: "cascade", via: ["case"] },
		person: { holds: false, reason: "Runs by Shield360's own users, under a user id. The story names no person: who a case is about stays sealed on the case." },
	},
	// SHIELD: when the analyst's own checks last ran in an environment, and who asked.
	AnalystCheckScan: {
		export: { include: false, reason: "When the AI analyst's checks last ran: operational state; what they found is in analyst_findings." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Holds the id of the user who last asked for a run and counts, never names." },
	},
	AnalystPatternWeight: {
		export: { include: false, reason: "How feedback weights each story pattern in an environment: vote counts and a multiplier, derived from analyst_findings' feedback." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Counts of useful and noise votes per pattern; never who voted." },
	},
	// SHIELD: AI Defense — the missed-threat detectors' last scan.
	SecurityMissedThreatScan: {
		export: { include: false, reason: "The detectors' last run and findings: derived from telemetry, recomputed every hour; the alerts they raised are exported." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Findings name apps, routes and hosts; actors are hashed user ids or client networks, never a name or a full address. The thresholds keep the id of the administrator who last changed them." },
	},
	// SHIELD: AI Defense — mined log templates (values masked) and the miner's state.
	AnalystLogTemplate: {
		export: { include: false, reason: "Log templates mined from the environment's own logs, values masked, with the analyst's label: derived from telemetry, which is exported from ClickHouse." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Templates have values (ids, emails, numbers, quoted text) replaced by placeholders; app names only." },
	},
	AnalystLogPatternScan: {
		export: { include: false, reason: "Where the log pattern miner has read up to: operational state and counts." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Times and counts only." },
	},
	// SHIELD: an environment's own additions to the AI catalogue, approved or rejected from the analyst's classification.
	AnalystCatalogEntry: {
		export: { include: true, set: "analyst_catalog_entries", scope: "config", note: "Domains, apps and MCP servers approved into or rejected from the environment's AI catalog, with who decided and when." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Holds the id of the user who decided and the name of a domain, app or MCP server, never a person's name." },
	},
	AnalystFinding: {
		export: { include: true, set: "analyst_findings", scope: "config", note: "What the AI analyst found, with its evidence, status and feedback, and the people its aliases stand for." },
		deletion: { kind: "cascade", via: ["organisation", "databaseConfig"] },
		person: {
			holds: true,
			export: { set: "analyst_findings" },
			erasure: "field-cleared",
			note: "Subjects map the aliases in a finding to people; with pseudonymization off the title, summary and evidence name them, and a feedback note may. A person export includes every finding that names them; erasure removes their subject entries and replaces their name in the text, keeping the finding.",
		},
	},

	// SHIELD: budgets on AI spend.
	Budget: {
		export: { include: true, set: "budgets", scope: "organisation", note: "Settings and the last measurement; the lock is left out." },
		deletion: { kind: "cascade", via: ["organisation", "project"] },
		person: {
			holds: true,
			export: { reason: "A budget is the organization's limit on spend, not the person's data; the spend itself is in the person export." },
			erasure: "deleted",
			note: "A per-person budget names the person it is on. Erasure deletes those budgets; alerts they raised never named the person.",
		},
	},

	// SHIELD: budget enforcement — override requests and decisions.
	BudgetOverride: {
		export: { include: true, set: "budget_overrides", scope: "organisation", note: "Requests, reasons, decisions and when each lifted its budget." },
		deletion: { kind: "cascade", via: ["budget"] },
		person: {
			holds: true,
			export: { reason: "An override is the organization's decision on its own limit; the spend itself is in the person export." },
			erasure: "deleted",
			note: "An override names the person it lifts the budget for. Erasure deletes those overrides: clearing the name would widen the override to everyone.",
		},
	},
	// SHIELD: vendor spend limits — caps set in vendors' consoles, mirrored by their connectors.
	VendorSpendLimit: {
		export: { include: true, set: "vendor_spend_limits", scope: "organisation", note: "Each limit as last read, with what the vendor counted against it." },
		deletion: { kind: "cascade", via: ["organisation", "project"] },
		person: {
			holds: true,
			export: { reason: "A limit is the organization's cap, set in the vendor; the person's spend is in the person export." },
			erasure: "deleted",
			note: "A member's limit names them by email and holds the vendor's spend figure for them. Erasure deletes those limits and, by cascade, their change history; alerts never named the person.",
		},
	},
	VendorSpendLimitChange: {
		export: { include: true, set: "vendor_spend_limit_changes", scope: "organisation", note: "Each change a sync noticed: before, after, and when it was seen." },
		deletion: { kind: "cascade", via: ["limit"] },
		person: {
			holds: true,
			export: { reason: "A change belongs to its limit; the person is named only on the limit." },
			erasure: "deleted",
			note: "Deleted with the person's limit, by cascade.",
		},
	},
	// SHIELD: chargeback — cost centres, mappings, allocation rules, the mode.
	CostCentre: {
		export: { include: true, set: "cost_centres", scope: "organisation", note: "Each cost center with its departments, teams, projects and API key ids nested." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "The organization's finance structure; an owner is one of its own users." },
	},
	CostCentreMapping: {
		export: { include: true, set: "cost_centres", scope: "nested", note: "Nested in its cost center." },
		deletion: { kind: "cascade", via: ["costCentre"] },
		person: { holds: false, reason: "Departments, teams, projects and API key ids — never a person." },
	},
	CostAllocationRule: {
		export: { include: true, set: "cost_allocation_rules", scope: "organisation" },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	ChargebackSettings: {
		export: { include: true, set: "chargeback_settings", scope: "organisation" },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},

	// SHIELD: SIEM export destinations.
	SiemDestination: {
		export: { include: true, set: "siem_destinations", scope: "organisation", note: "Settings exported; credentials reported only as present." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	// SHIELD: block everywhere — blocks fanned out to every enforcing layer, and each layer's outcome.
	BlockAction: {
		export: { include: false, reason: "Operational record of blocks against attacking traffic; the audit log carries who blocked what." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Blocked network addresses, ASNs, countries or agent ids of attacking traffic, not people the collector reports on. The creator is a user id." },
	},
	BlockActionTarget: {
		export: { include: false, reason: "Each layer's outcome for a block; meaningless without the block, which is not exported." },
		deletion: { kind: "cascade", via: ["block"] },
		person: noPerson,
	},
	// SHIELD: agent tests
	AgentTestTarget: {
		export: { include: true, set: "agent_test_targets", scope: "project", note: "Settings name vault keys, never their values; header values redacted." },
		deletion: { kind: "cascade", via: ["project"] },
		person: { holds: false, reason: "What the organization's agent tests call: endpoints, gateway agents and prompts." },
	},
	AgentTestSuite: {
		export: { include: true, set: "agent_test_suites", scope: "project", note: "The suite YAML, as written." },
		deletion: { kind: "cascade", via: ["project"] },
		person: { holds: false, reason: "Test suites written by administrators; their prompts are synthetic." },
	},
	AgentTestRun: {
		export: { include: true, set: "agent_test_runs", scope: "organisation", note: "Each run with its per-test results nested; transcripts were masked before they were stored." },
		deletion: { kind: "cascade", via: ["suite"] },
		person: { holds: false, reason: "Runs of synthetic tests against agents, not data about monitored people." },
	},
	AgentTestResult: {
		export: { include: true, set: "agent_test_runs", scope: "nested" },
		deletion: { kind: "cascade", via: ["run"] },
		person: { holds: false, reason: "Per-test outcomes of synthetic prompts, masked before storage." },
	},

	// SHIELD: sequence policies. Configuration the organisation wrote: which
	// built-ins are on and how, its own rules and their test fixtures.
	SequencePolicy: {
		export: { include: true, set: "sequence_policies", scope: "config", note: "Rules and fixtures as written." },
		deletion: { kind: "cascade", via: ["project", "databaseConfig"] },
		person: { holds: false, reason: "Rules and synthetic test fixtures written by administrators." },
	},
	SequencePolicySettings: {
		export: { include: true, set: "sequence_policy_settings", scope: "config" },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	// SHIELD: detection rules — definitions as written, their history and their cooldowns.
	DetectionRule: {
		export: { include: true, set: "detection_rules", scope: "config", note: "Each rule's definition, actions, schedule and run state as saved." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Rules written by administrators over event fields; matches name nobody in the rule." },
	},
	DetectionRuleVersion: {
		export: { include: false, reason: "Earlier copies of the rules exported in detection_rules." },
		deletion: { kind: "cascade", via: ["rule"] },
		person: { holds: false, reason: "Copies of a rule as it was saved." },
	},
	// SHIELD: feature flags — each environment's flags as saved, and their history.
	// SHIELD: log pipelines — each environment's log processors and their versions.
	LogPipeline: {
		export: { include: true, set: "log_pipelines", scope: "config", note: "Each environment's log pipeline steps as saved, whether it runs, its version and its ingest counters." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Parsing, redaction and drop rules; counters are line counts only." },
	},
	LogPipelineVersion: {
		export: { include: true, set: "log_pipeline_versions", scope: "config", note: "Every saved version of each log pipeline." },
		deletion: { kind: "cascade", via: ["pipeline"] },
		person: { holds: false, reason: "Copies of a pipeline as it was saved." },
	},
	// SHIELD: spam filters — each environment's drop and sample rules, and what each did per hour.
	SpamFilterRule: {
		export: { include: true, set: "spam_filter_rules", scope: "config", note: "Each environment's spam filter rules: conditions, action, mode, and who last changed them." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Rules written by administrators over telemetry fields such as service names and routes." },
	},
	SpamFilterRuleHour: {
		export: { include: true, set: "spam_filter_rule_hours", scope: "config", note: "What each rule matched, dropped and kept per hour, with estimated bytes." },
		deletion: { kind: "cascade", via: ["rule"] },
		person: { holds: false, reason: "Counts and estimated bytes only; nothing a record said." },
	},
	// SHIELD: log-based metrics — definitions (their points are in the tenant's ClickHouse).
	LogMetric: {
		export: { include: true, set: "log_metrics", scope: "config", note: "Each log-based metric's key, name, measure, filters, groups, interval and how far it is computed." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Metric definitions over log fields; no log text or people." },
	},
	// SHIELD: saved views of the telemetry explorers.
	TelemetrySavedView: {
		export: { include: true, set: "telemetry_saved_views", scope: "config", note: "Each saved explorer view's name, signal, filters, range and whether it is shared." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Filter settings people saved for themselves; they name services and attributes, not people the collector reports on." },
	},
	// SHIELD: code security — scans uploaded by `shield360 scan`.
	CodeScan: {
		export: { include: true, set: "code_scans", scope: "config", note: "Each code or image scan's app, target (a directory name or image reference), commit, branch, scanner version, counts by severity, and who uploaded it (an API key or a user id)." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Scan summaries of an app's code and packages; they name apps and packages, not people the collector reports on." },
	},
	CodeScanFinding: {
		export: { include: true, set: "code_scan_findings", scope: "config", note: "The vulnerabilities, failed configuration checks and committed secrets of each target's latest scan: advisory or rule id, package and version, severity, title, file and line. A secret is its rule, file and line; its value never reaches Shield360." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Findings in an app's code and packages, not data about people the collector reports on." },
	},
	CodeScanComponent: {
		export: { include: true, set: "code_scan_components", scope: "config", note: "The packages and versions each target's latest scan found in use (its software bill of materials), and which are AI components." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Package names and versions, not data about people the collector reports on." },
	},
	CodeFindingStatus: {
		export: { include: true, set: "code_finding_statuses", scope: "config", note: "The status a team set on each code finding (open, fixed, accepted risk), by fingerprint, with an optional note and who last changed it (a user id)." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: ADMINS },
	},
	FeatureFlag: {
		export: { include: true, set: "feature_flags", scope: "config", note: "Each flag's key, name, type, variations, on/off state, targeting rules, fallthrough, app and version as saved." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Flags written by administrators; targeting values name attributes, not people the collector reports on." },
	},
	FeatureFlagVersion: {
		export: { include: false, reason: "Earlier copies of the flags exported in feature_flags." },
		deletion: { kind: "cascade", via: ["flag"] },
		person: { holds: false, reason: "Copies of a flag as it was saved." },
	},
	// SHIELD: feature flags — segments, scheduled rollouts, automations and experiments.
	FeatureFlagSegment: {
		export: { include: true, set: "feature_flag_segments", scope: "config", note: "Each segment's key, name, description, conditions and version." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Segments written by administrators; conditions name attributes, not people the collector reports on." },
	},
	FeatureFlagSchedule: {
		export: { include: true, set: "feature_flag_schedules", scope: "config", note: "Each scheduled rollout: the flag, its steps and their outcomes, status and author (a user id)." },
		deletion: { kind: "cascade", via: ["flag"] },
		person: { holds: false, reason: "Rollout plans written by administrators." },
	},
	FeatureFlagAutomation: {
		export: { include: true, set: "feature_flag_automations", scope: "config", note: "Each automation: the flag, its trigger (budget and threshold, or detection rule), action, state and author (a user id)." },
		deletion: { kind: "cascade", via: ["flag"] },
		person: { holds: false, reason: "Automations written by administrators." },
	},
	FeatureFlagExperiment: {
		export: { include: true, set: "feature_flag_experiments", scope: "config", note: "Each experiment: the flag, metric, control, minimum sample, status and dates. Results are computed from telemetry, not stored." },
		deletion: { kind: "cascade", via: ["flag"] },
		person: { holds: false, reason: "Experiments defined by administrators." },
	},
	// SHIELD: security cases and the review queue.
	SecurityCase: {
		export: {
			include: true,
			set: "security_cases",
			scope: "config",
			note: "Each case: title, description, severity, status, source, assignee (a user id), SLA due date, resolution, whether it is about a person or a computer (never the hash or the sealed name), linked detection rule and finding, and when.",
		},
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: {
			holds: true,
			export: { set: "security_cases" },
			erasure: "field-cleared",
			note: "A case is about a person by a keyed hash of their name, with the name sealed for the audited reveal; its text may name them too. A person export lists the cases about them; erasure clears the hash, the sealed name and any text naming them, keeping the case.",
		},
	},
	SecurityCaseEvidence: {
		export: { include: true, set: "security_case_evidence", scope: "config", note: "What each case links to: the kind, the id in its own store, when it happened and structured facts (category, outcome, tool, kinds). Never content." },
		deletion: { kind: "cascade", via: ["case", "databaseConfig"] },
		person: { holds: false, reason: "Ids and structured facts only; who the case is about is on the case." },
	},
	SecurityCaseEvent: {
		export: { include: true, set: "security_case_events", scope: "config", note: "Each step of each case: the action, the statuses, the names of the fields set, a comment's text, who (a user id) and when." },
		deletion: { kind: "cascade", via: ["case", "databaseConfig"] },
		person: { holds: false, reason: "Steps by Shield360's own users; a comment naming an erased person is replaced on erasure (lib/platform/cases/people.ts)." },
	},
	ReviewSamplingPolicy: {
		export: { include: true, set: "review_sampling_policies", scope: "config", note: "Each sampling policy: its source, rate, limits, filters and schedule." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: noPerson,
	},
	ReviewItem: {
		export: { include: true, set: "review_items", scope: "config", note: "Each sampled interaction or decision: its reference, metadata, whether it is about a person (never the hash or the sealed name), and the review's outcome, note and reviewer. Never content." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: {
			holds: true,
			export: { set: "review_items" },
			erasure: "field-cleared",
			note: "A sampled item is about a person by a keyed hash, with the name sealed. A person export lists the items about them; erasure clears the hash and the sealed name, keeping the review.",
		},
	},
	DetectionGroupState: {
		export: { include: false, reason: "Cooldown state: keyed hashes of what matched and when, meaningless outside the platform." },
		deletion: { kind: "cascade", via: ["rule"] },
		person: { holds: false, reason: "Keyed hashes only, never a name." },
	},

	// Platform-wide
	ScheduledJob: {
		export: { include: false, reason: "Global: the platform's own job schedule." },
		deletion: { kind: "retained", reason: "Global: belongs to no organization." },
		person: noPerson,
	},
	Lease: {
		export: { include: false, reason: "Global: which pod holds a fleet-wide task." },
		deletion: { kind: "retained", reason: "Global: belongs to no organization." },
		person: noPerson,
	},
	// SHIELD: licensing (self-hosted).
	PlatformLicense: {
		export: { include: false, reason: "Global: the deployment's license, not an organization's data." },
		deletion: { kind: "retained", reason: "Global: belongs to no organization." },
		person: noPerson,
	},
	PlatformState: {
		export: { include: false, reason: "Global: when the deployment first ran unlicensed and was first licensed." },
		deletion: { kind: "retained", reason: "Global: belongs to no organization." },
		person: noPerson,
	},
	// SHIELD: code security — the OSV.dev cache, the same for every organization.
	VulnAdvisory: {
		export: { include: false, reason: "Global: public advisories from OSV.dev, not an organization's data." },
		deletion: { kind: "retained", reason: "Global: belongs to no organization; pruned when no package names it." },
		person: noPerson,
	},
	VulnPackageQuery: {
		export: { include: false, reason: "Global: which public advisories affect a public package version." },
		deletion: { kind: "retained", reason: "Global: belongs to no organization; pruned after 30 days unchecked." },
		person: noPerson,
	},
	// SHIELD: product modules.
	PlatformLicenseAddOn: {
		export: { include: false, reason: "Global: the deployment's module licenses, not an organization's data." },
		deletion: { kind: "retained", reason: "Global: belongs to no organization." },
		person: noPerson,
	},
	// SHIELD: licensing — signed revocation lists (licence ids only).
	PlatformLicenseRevocations: {
		export: { include: false, reason: "Global: the deployment's license revocation list, not an organization's data." },
		deletion: { kind: "retained", reason: "Global: belongs to no organization." },
		person: noPerson,
	},
	PatchFeedVersion: {
		export: { include: false, reason: "Global: Shield360's signed CVE protection feed (virtual patches), not an organization's data." },
		deletion: { kind: "retained", reason: "Global: belongs to no organization." },
		person: noPerson,
	},
	KnownCveAdvisory: {
		export: { include: false, reason: "Global: public advisories imported from OSV.dev, not an organization's data." },
		deletion: { kind: "retained", reason: "Global: belongs to no organization." },
		person: noPerson,
	},
	KnownCveSignal: {
		export: { include: false, reason: "Global: public CISA KEV and FIRST EPSS data per CVE." },
		deletion: { kind: "retained", reason: "Global: belongs to no organization." },
		person: noPerson,
	},
	KnownCveImportRun: {
		export: { include: false, reason: "Global: when the public advisory import ran and how it went." },
		deletion: { kind: "retained", reason: "Global: belongs to no organization." },
		person: noPerson,
	},
	LicenseRevocationList: {
		export: { include: false, reason: "Global: Shield360's published license revocation list, not an organization's data." },
		deletion: { kind: "retained", reason: "Global: belongs to no organization." },
		person: noPerson,
	},
	// SHIELD: licensing — licences the hosted SaaS signed for self-hosted customers.
	IssuedLicense: {
		export: { include: false, reason: "Global: Shield360's own record of the licenses it sold, not an organization's data." },
		deletion: { kind: "retained", reason: "Global: Shield360's commercial record, belonging to no organization." },
		person: noPerson,
	},
	// SHIELD: customer portal — Shield360's own records of its self-hosted
	// customers (commercial and support), written only in the cloud edition.
	// They belong to no organisation, so an organisation's export and deletion
	// never touch them. The people in them are a customer's staff who use the
	// portal, not people the collector reports on.
	PortalCustomer: {
		export: { include: false, reason: "Global: Shield360's own record of a self-hosted customer, not an organization's data." },
		deletion: { kind: "retained", reason: "Global: Shield360's commercial record, belonging to no organization." },
		person: noPerson,
	},
	PortalEntitlement: {
		export: { include: false, reason: "Global: what a self-hosted customer bought from Shield360, not an organization's data." },
		deletion: { kind: "retained", reason: "Global: Shield360's commercial record, belonging to no organization." },
		person: noPerson,
	},
	PortalUser: {
		export: { include: false, reason: "Global: a customer's portal sign-in (email, name, password hash), not an organization's data." },
		deletion: { kind: "retained", reason: "Global: belongs to a portal customer, not an organization; removed with the customer." },
		person: { holds: false, reason: "A customer's staff contact for the Shield360 portal, not a person the collector reports on." },
	},
	PortalLoginToken: {
		export: { include: false, reason: "Short-lived, single-use portal sign-in tokens (hashed)." },
		deletion: { kind: "retained", reason: "Global: belongs to a portal user, not an organization, and expires on its own." },
		person: noPerson,
	},
	PortalSession: {
		export: { include: false, reason: "Portal sign-in sessions and their hashed tokens." },
		deletion: { kind: "retained", reason: "Global: belongs to a portal user, not an organization, and expires on its own." },
		person: noPerson,
	},
	PortalDeployment: {
		export: { include: false, reason: "Global: a self-hosted install a customer registered with Shield360, not an organization's data." },
		deletion: { kind: "retained", reason: "Global: Shield360's licensing record, belonging to no organization." },
		person: noPerson,
	},
	PortalSsoConfig: {
		export: { include: false, reason: "Global: how a portal customer's people sign in (identity provider settings, encrypted client secret), not an organization's data." },
		deletion: { kind: "retained", reason: "Global: belongs to a portal customer, not an organization; removed with the customer." },
		person: noPerson,
	},
	PortalSsoDomain: {
		export: { include: false, reason: "Global: email domains a portal customer claims for sign-in and their DNS verification state." },
		deletion: { kind: "retained", reason: "Global: belongs to a portal customer, not an organization; removed with the customer." },
		person: noPerson,
	},
	PortalSsoRequest: {
		export: { include: false, reason: "Outstanding portal SSO sign-ins (hashed state, encrypted PKCE verifier), kept ten minutes." },
		deletion: { kind: "retained", reason: "Global: belongs to a portal customer, not an organization, and expires on its own." },
		person: noPerson,
	},
	PortalSsoAssertion: {
		export: { include: false, reason: "IDs of accepted portal SAML assertions, kept until they expire for replay protection." },
		deletion: { kind: "retained", reason: "Global: belongs to a portal customer, not an organization, and expires on its own." },
		person: noPerson,
	},
	SupportTicket: {
		export: { include: false, reason: "Global: a portal customer's support request to Shield360, not an organization's data." },
		deletion: { kind: "retained", reason: "Global: Shield360's support record, belonging to no organization." },
		person: noPerson,
	},
	SupportMessage: {
		export: { include: false, reason: "Global: messages on a portal customer's support ticket, not an organization's data." },
		deletion: { kind: "retained", reason: "Global: Shield360's support record, belonging to no organization; removed with its ticket." },
		person: { holds: false, reason: "Written by a customer's staff or Shield360 staff about support, not about a person the collector reports on." },
	},
	PortalAccessRequest: {
		export: { include: false, reason: "Global: someone asking Shield360 for customer portal access (name, work email, company), not an organization's data." },
		deletion: { kind: "retained", reason: "Global: Shield360's own sales record, belonging to no organization." },
		person: { holds: false, reason: "A prospective customer's contact asking Shield360 for portal access, not a person the collector reports on." },
	},
	OrganisationModuleGrant: {
		export: { include: false, reason: "Which modules the organization holds outside its subscription: commercial state, not the organization's data." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	// SHIELD: SAML single sign-on and SCIM provisioning.
	OrganisationSsoConfig: {
		export: { include: false, reason: "How members sign in (identity provider metadata and the role mapping): configuration the customer's identity provider holds the source of." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	OrganisationSsoDomain: {
		export: { include: false, reason: "Email domains claimed for sign-in and their DNS verification state: configuration, not data." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	SamlRequest: {
		export: { include: false, reason: "Outstanding SAML request IDs, kept ten minutes for InResponseTo checks." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	SamlAssertion: {
		export: { include: false, reason: "IDs of accepted SAML assertions, kept until they expire for replay protection." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	SamlLoginCode: {
		export: { include: false, reason: "Short-lived, single-use sign-in credentials (hashes only)." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	ScimToken: {
		export: { include: false, reason: "Credentials for SCIM provisioning (only their hashes are stored); they are revoked, not exported." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	ScimUser: {
		export: { include: false, reason: "Provisioning records mirroring the customer's identity provider, which is their source of record." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: ADMINS },
	},
	ScimGroup: {
		export: { include: false, reason: "Group names pushed by the customer's identity provider, which is their source of record." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	ScimGroupMember: {
		export: { include: false, reason: "Who is in each provisioned group, mirroring the identity provider." },
		deletion: { kind: "cascade", via: ["group"] },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: workspaces — access groups.
	AccessGroup: {
		export: { include: false, reason: "Access configuration (which workspaces a group opens), not the customer's data; shown on the Groups page." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	AccessGroupMember: {
		export: { include: false, reason: "Who is in each access group; access configuration an administrator manages." },
		deletion: { kind: "cascade", via: ["group"] },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: shield360.ai assessment leads.
	// SHIELD: managed services.
	ProviderGrant: {
		export: {
			include: true,
			set: "provider_grants",
			scope: "organisation",
			note: "Which monitoring provider was let in, until when, who granted and who revoked it.",
		},
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: ADMINS },
	},
	ManagedFinding: {
		export: {
			include: true,
			set: "managed_findings",
			scope: "organisation",
			note: "What the monitoring provider reported: severity, category, title, summary, recommendation, the alerts and cases it concerned, and what the organization did about it.",
		},
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Written by the provider's staff, who cannot see names behind pseudonyms; findings refer to alerts and cases by id." },
	},
	// SHIELD: investigation template.
	InvestigationEdit: {
		export: {
			include: true,
			set: "investigation_edits",
			scope: "organisation",
			note: "Analysts' edits to the generated investigation of an alert, incident, case, detection event or managed finding: the record, the section, the text, who (a user id) and when.",
		},
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Written by Shield360's own users about records they may read, which name people by pseudonym only, as case comments." },
	},
	// SHIELD: managed tiers — customer-approved actions and pre-approved playbooks.
	ManagedActionRequest: {
		export: {
			include: true,
			set: "managed_action_requests",
			scope: "organisation",
			note: "Each action the monitoring provider asked for or ran under a playbook: what (an address, advisory, route or device id), why, the decision, when it ran and as whom, its undo and whether it was undone.",
		},
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Written by the provider's staff about Edge clients, apps, routes and device ids; never people the collector reports on." },
	},
	ManagedPlaybook: {
		export: {
			include: true,
			set: "managed_playbooks",
			scope: "organisation",
			note: "The playbooks the organization pre-approved for its provider: environment, template, name, limits (duration, routes, apps), who approved and revoked them and when.",
		},
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: managed relay — the outbound feed to the provider's operator console.
	ManagedRelay: {
		export: { include: false, reason: "The relay's connection: the console's address and key, this install's key pair and when it last sent. Keys and send state, not the organization's data." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Keys, flags and times; no people." },
	},
	ManagedRelayInbound: {
		export: { include: false, reason: "Which console messages were applied or refused, by id; what they made is exported with managed findings and actions." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Message ids, outcomes and the ids of what they made; no people." },
	},
	// SHIELD: operator console — the provider's own deployment, never a customer's.
	OpsConsoleKey: {
		export: { include: false, reason: "Global: the operator console's signing key, not an organization's data." },
		deletion: { kind: "retained", reason: "Global: belongs to no organization." },
		person: { holds: false, reason: "A key pair; no people." },
	},
	OpsCustomer: {
		export: { include: false, reason: "Global: the provider's record of a customer whose relay reports to its operator console." },
		deletion: { kind: "retained", reason: "Global: the provider's record, belonging to no organization on this deployment." },
		person: { holds: false, reason: "Redacted counts, severities and statuses; person names are never relayed." },
	},
	OpsBatch: {
		export: { include: false, reason: "Global: relay batch ids the operator console has seen." },
		deletion: { kind: "retained", reason: "Global: the provider's operator console record, removed with its customer there, never with an organization here." },
		person: noPerson,
	},
	OpsItem: {
		export: { include: false, reason: "Global: the operator console's queue, built from what customers' relays sent." },
		deletion: { kind: "retained", reason: "Global: the provider's operator console record, removed with its customer there, never with an organization here." },
		person: { holds: false, reason: "Ids, severities, statuses and times; titles only where the customer opted in. Assignees are the provider's own staff." },
	},
	OpsOutbound: {
		export: { include: false, reason: "Global: messages the operator console signed for a customer's relay." },
		deletion: { kind: "retained", reason: "Global: the provider's operator console record, removed with its customer there, never with an organization here." },
		person: { holds: false, reason: "Written by the provider's staff about the customer's findings and actions." },
	},
	OpsCustomerMonth: {
		export: { include: false, reason: "Global: a customer's monthly managed-service counts as its relay reported them." },
		deletion: { kind: "retained", reason: "Global: the provider's operator console record, removed with its customer there, never with an organization here." },
		person: noPerson,
	},
	// SHIELD: the AI spend & risk report's monthly email.
	AiSpendRiskReportSchedule: {
		export: {
			include: true,
			set: "ai_spend_risk_report_schedules",
			scope: "organisation",
			note: "Whether each environment's monthly report email is on, its recipients and the last month sent; the lock is left out.",
		},
		deletion: { kind: "cascade", via: ["organisation", "databaseConfig"] },
		person: { holds: false, reason: "Recipients are the organization's own members, not people the collector reports on; the report itself is never stored." },
	},
	// SHIELD: CVE impact reports and the report center.
	CveImpactEvent: {
		export: {
			include: true,
			set: "cve_impact_events",
			scope: "organisation",
			note: "Known CVEs matched to packages the environments run: the advisory, the package and versions, severity, KEV and EPSS, the fixed version, and when it was found, escalated, notified and resolved.",
		},
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Public advisory facts and package names and versions; nothing about people." },
	},
	CveImpactReportSettings: {
		export: {
			include: true,
			set: "cve_impact_report_settings",
			scope: "organisation",
			note: "Whether CVE impact reports are sent, whether medium severity is included, and the member emails that receive them.",
		},
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Recipients are the organization's own members, not people the collector reports on." },
	},
	GeneratedReport: {
		export: {
			include: true,
			set: "generated_reports",
			scope: "organisation",
			note: "Reports generated in the report center or sent with a CVE impact notification: the type, what it covered, its content, who generated it (a user id) and when.",
		},
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Aggregates and advisory facts; people in an AI spend & risk report are pseudonymized unless the generator could see them, and the report names the collector's user names only then." },
	},
	AssessmentLead: {
		export: { include: false, reason: "The hosted deployment's own marketing leads; no organization owns them." },
		deletion: { kind: "retained", reason: "Global: not organization data. Deleted after two years by the daily retention job, or stopped by the person's unsubscribe link." },
		person: { holds: false, reason: "Website visitors who asked for a report, not monitored people." },
	},
	// SHIELD: usage metering.
	UsageSnapshot: {
		export: {
			include: true,
			set: "usage_snapshots",
			scope: "organisation",
			note: "Monitored people and production AI applications per month: counts, application (service) names and their AI calls. The install-wide rows of a self-hosted deployment belong to no organization and are not exported.",
		},
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Counts per month and application names; who the people are is never stored." },
	},
	// SHIELD: usage reporting.
	UsageReportSender: {
		export: { include: false, reason: "Global: this self-hosted install's own usage report key and when it last reported, not an organization's data." },
		deletion: { kind: "retained", reason: "Global: belongs to no organization." },
		person: { holds: false, reason: "A key pair and report times; no people." },
	},
	PortalUsageKey: {
		export: { include: false, reason: "Global: the usage report key Shield360 pinned for a customer's registered install, not an organization's data." },
		deletion: { kind: "retained", reason: "Global: Shield360's licensing record, belonging to no organization; removed with the deployment." },
		person: { holds: false, reason: "A public key and its fingerprint; no people." },
	},
	PortalUsageReport: {
		export: { include: false, reason: "Global: the usage a customer's self-hosted install reported to Shield360 (counts per month), not an organization's data." },
		deletion: { kind: "retained", reason: "Global: Shield360's licensing record, belonging to no organization; removed with the deployment or customer." },
		person: { holds: false, reason: "Counts per month, a license id and a version; who the people are is never sent." },
	},
	// SHIELD: NAIC AIS Program — the filing profile, program documents, governance bodies, people, training and Exhibit B answers.
	NaicFilingProfile: {
		export: { include: true, set: "naic_filing_profiles", scope: "organisation", note: "The header every NAIC exhibit carries: company and group names, NAIC codes and the filing contact." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "The company's filing contact, one of the customer's own staff named for its regulator, not a person the collector reports on." },
	},
	AisProgramDocument: {
		export: { include: true, set: "ais_program_documents", scope: "organisation", note: "Each version of each AIS program document: its type, title, version, status, adoption and approver, what it governs, review schedule, where it is kept and its sections and pages. Never the document itself." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Document metadata; the approver is a governance body or a member of management, named by the organization." },
	},
	AisProgramDocumentEvent: {
		export: { include: true, set: "ais_program_document_events", scope: "organisation", note: "Each step of each program document: the action, who approved it, a note, who (a user id) and when." },
		deletion: { kind: "cascade", via: ["document", "organisation"] },
		person: { holds: false, reason: "Approval steps; the actor is one of Shield360's own users (an administrator), named by id only." },
	},
	AisCommittee: {
		export: { include: true, set: "ais_committees", scope: "organisation", note: "Each governance body: its type, charter, members and their roles, meeting cadence and board reporting." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Members are the customer's directors and managers named in a governance charter, not people the collector reports on." },
	},
	AisProgramPerson: {
		export: { include: true, set: "ais_program_people", scope: "organisation", note: "Accountable roles and subject-matter experts: name, title, area and contact, as the organization lists them for its regulator." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "Staff the organization names as accountable or as experts for its regulator, not people the collector reports on." },
	},
	AisTrainingProgramme: {
		export: { include: true, set: "ais_training_programmes", scope: "organisation", note: "Each AI training program: its audience, description, document, where prohibited practices are stated and how often it repeats." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: noPerson,
	},
	AisTrainingCompletion: {
		export: { include: true, set: "ais_training_completions", scope: "organisation", note: "Each imported training completion: the program, the person's name and email as the learning system gave them, and the day." },
		deletion: { kind: "cascade", via: ["programme", "organisation"] },
		person: {
			holds: true,
			export: { set: "ais_training_completions" },
			erasure: "deleted",
			note: "A completion says a person completed a training program. A person export includes the completions under their name or email; erasure deletes them.",
		},
	},
	NaicExhibitBAnswer: {
		export: { include: true, set: "naic_exhibit_b_answers", scope: "organisation", note: "Each Exhibit B answer: the form and item, the documents and Shield360 records it points at, the response text and whether it is an unconfirmed draft." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: "The company's answers about its program; free text written by its administrators." },
	},
	// SHIELD: gated demo.
	DemoLead: {
		export: { include: false, reason: "Global: people who asked Shield360 for a demo, Shield360's own sales contacts, not an organization's data." },
		deletion: { kind: "retained", reason: "Global: belongs to no organization; removed on request from Shield360's sales records." },
		person: { holds: false, reason: "Shield360's own prospects, not people the collector reports on." },
	},
	// SHIELD: compliance toolkit.
	ToolkitLead: {
		export: { include: false, reason: "Global: people who downloaded a Shield360 compliance toolkit, Shield360's own sales contacts, not an organization's data." },
		deletion: { kind: "retained", reason: "Global: belongs to no organization; removed on request from Shield360's sales records." },
		person: { holds: false, reason: "Shield360's own prospects, not people the collector reports on." },
	},
	// SHIELD: trust center — Shield360's own public trust page.
	TrustComplianceStatus: {
		export: { include: false, reason: "Global: Shield360's own compliance statuses on its public trust page, not an organization's data." },
		deletion: { kind: "retained", reason: "Global: belongs to no organization; changed by Shield360's platform administrators." },
		person: { holds: false, reason: "About Shield360's compliance program; the editor is a platform administrator's user id." },
	},
	TrustPolicyState: {
		export: { include: false, reason: "Global: which of Shield360's own policies its trust page publishes, not an organization's data." },
		deletion: { kind: "retained", reason: "Global: belongs to no organization; changed by Shield360's platform administrators." },
		person: { holds: false, reason: "About Shield360's policy documents; the editor is a platform administrator's user id." },
	},
	TrustAccessRequest: {
		export: { include: false, reason: "Global: people who asked Shield360 to read a request-only policy, Shield360's own contacts, not an organization's data." },
		deletion: { kind: "retained", reason: "Global: belongs to no organization; removed on request from Shield360's own records." },
		person: { holds: false, reason: "Shield360's own contacts, not people the collector reports on." },
	},
	// SHIELD: "Secured by Shield360" badge.
	AppBadge: {
		export: { include: true, set: "app_badges", scope: "config", note: "Each app's public badge: its settings (checks, sites, display name) and its last evaluation." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "About an app (its service name); the creator is an administrator's user id." },
	},
	// SHIELD: Shield360 Bot Check.
	BotCheckSite: {
		export: { include: true, set: "bot_check_sites", scope: "config", note: "Each site's name, public key, host names and mode; never the secret or its hash." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "About a website; the creator is an administrator's user id." },
	},
	BotCheckEvent: {
		export: { include: true, set: "bot_check_events", scope: "config", note: "Each check of a site: outcome, verdict, signal codes, host and any verified agent's name; never a token or an address." },
		deletion: { kind: "cascade", via: ["databaseConfig", "site"] },
		person: { holds: false, reason: "Visitors to the customer's own website, not people the collector reports on; an address only as a keyed per-site hash Shield360 cannot look up by person." },
	},
	BotCheckChallengeCount: {
		export: { include: false, reason: "Hourly counts of challenges issued, kept 30 days for the completion rate; the checks themselves are exported as bot_check_events." },
		deletion: { kind: "cascade", via: ["site"] },
		person: { holds: false, reason: "A number per site and hour; no visitor, address or token." },
	},
	// SHIELD: browser monitoring (RUM).
	BrowserKey: {
		export: { include: true, set: "browser_keys", scope: "config", note: "Each public browser key: its name, key, allowed origins and kept query parameters, and when it was revoked or last used." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "A public key for a website; the creator is an administrator's user id." },
	},
	// SHIELD: cost per end customer.
	EndCustomerSettings: {
		export: { include: true, set: "end_customer_settings", scope: "organisation", note: "Whether tenant ids are hashed and the cost-share threshold." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "A setting of the organisation's." },
	},
	EndCustomer: {
		export: { include: true, set: "end_customers", scope: "config", note: "The organisation's own customers as synced from its billing connector: id, name, plan, MRR and the tenant ids that stand for each." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "The organisation's business customers, not people the collector reports on." },
	},
	EndCustomerRevenue: {
		export: { include: true, set: "end_customer_revenue", scope: "config", note: "Revenue per customer per month, entered, imported or synced." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Revenue of the organisation's business customers." },
	},
	EndCustomerUsagePush: {
		export: { include: true, set: "end_customer_usage_pushes", scope: "config", note: "Each AI usage push to the organisation's own Base316 meter: customer, hour, quantity and outcome." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Usage per business customer; end-user ids are never in it." },
	},
	// SHIELD: AI app security.
	AiSecurityAppPolicy: {
		export: { include: true, set: "ai_security_policies", scope: "config", note: "Each app's AI security settings: modes per check, allow-lists, tool permission rules and limits." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "App configuration; role and attribute names, not people." },
	},
	// SHIELD: data retention — purges a shortened period queued.
	RetentionPurgeJob: {
		export: { include: false, reason: "Operational queue of retention purges; the audit log records each one." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Environment ids and periods only." },
	},
	AiSecurityToolPin: {
		export: { include: true, set: "ai_security_tool_pins", scope: "config", note: "MCP tools apps reported, their descriptions, and whether each was approved." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Tool metadata written by tool authors; only the deciding member's id." },
	},
	// SHIELD: response rules.
	ResponseSettings: {
		export: { include: false, reason: "Two switches and a threshold, set again in the console." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Only the id of the member who last changed it." },
	},
	ResponseRule: {
		export: { include: false, reason: "Security automation settings, set again in the console." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Only the ids of the members who wrote it." },
	},
	// SHIELD: our networks — an organization's named networks for the live map.
	OrganisationNetwork: {
		export: { include: false, reason: "Names and ranges of the organization's own networks, set again in the console." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Office, home and egress networks the organization named; only the id of the member who added one." },
	},
	ResponseAllowEntry: {
		export: { include: false, reason: "Addresses and key ids no rule acts on, set again in the console." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Addresses of networks and machines, not people the collector reports on." },
	},
	ResponseAction: {
		export: { include: false, reason: "Short-lived operational records of what a rule did to a client; challenges and blocks last hours at most." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Addresses of clients that tripped a rule, not people the collector reports on." },
	},
	ResponseRuleRun: {
		export: { include: false, reason: "When the environment's rules last ran." },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	// SHIELD: SOAR playbooks, threat intel and risk scoring.
	SecurityPlaybook: {
		export: { include: false, reason: "Security automation settings (triggers and steps), set again in the console." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Only the ids of the members who wrote it; steps name channels by id, never a secret." },
	},
	SecurityPlaybookRun: {
		export: { include: false, reason: "Operational records of what a playbook did, kept 90 days." },
		deletion: { kind: "cascade", via: ["playbook"] },
		person: { holds: false, reason: "Alert, case and client references and the approving member's id; people appear only as pseudonyms." },
	},
	SecurityPlaybookSettings: {
		export: { include: false, reason: "One switch, set again in the console." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Only the id of the member who last changed it." },
	},
	ThreatIntelFeed: {
		export: { include: false, reason: "Feed addresses and refresh settings, set again in the console; the credential is never exported." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Public threat feeds; only the creator's user id." },
	},
	ThreatIntelIndicator: {
		export: { include: false, reason: "Copies of third-party threat feeds and hand-entered indicators; feeds are imported again." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Addresses, domains, URLs and hashes of attacker infrastructure, not people the collector reports on." },
	},
	ThreatIntelMatch: {
		export: { include: false, reason: "Operational records of indicators seen in traffic, refreshed every few minutes." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "The matched indicator and counts; no person, request content or client beyond the indicator itself." },
	},
	SecurityEntityRisk: {
		export: { include: false, reason: "Scores recomputed every few minutes from the detections they explain." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "A person is kept only as the keyed pseudonym alerts already carry; the score is recomputed and its signals decay." },
	},
	SecurityAutomationState: {
		export: { include: false, reason: "When the environment was last matched and scored." },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	// SHIELD: business command centers — spend spikes marked as expected.
	CommandCenterAcknowledgement: {
		export: { include: false, reason: "Which spend spikes someone marked as expected for a month: a screen's dismissal, not a record of the organization." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "The item is kept as its dimension and a hash of its name, never the name; the marker is a user id." },
	},
	// SHIELD: query dashboards — dashboards of query-engine panels, per workspace.
	QueryDashboard: {
		export: { include: true, set: "query_dashboards", scope: "config", note: "Each query dashboard's workspace, title, description, panels (queries, formulas, layout, display options) and variables." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Query definitions and layouts; the creator and last editor are user ids, and no telemetry is stored." },
	},
	// SHIELD: security rules engine — each environment's rule set versions.
	SecurityRuleSetVersion: {
		export: { include: true, set: "security_rule_set_versions", scope: "config", note: "Each version of an environment's security rule set: its ordered rules (threat, source ranges, countries and network owners, apps, paths, methods, action, where enforced), the Edge routes of each app, managed rule groups, the change comment, and who changed or approved it (user ids)." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Rules about traffic and address ranges an administrator wrote; the author and approver are user ids." },
	},
	// SHIELD: identity-aware access — identity providers and Edge sign-in keys.
	EdgeIdentityProvider: {
		export: { include: false, reason: "An identity provider's settings with its encrypted client secret, which the export must not carry." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: ADMINS },
	},
	EdgeAuthKeys: {
		export: { include: false, reason: "Encrypted session, pseudonym and signing keys for Edge sign-in; never exported." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Keys only; nothing about a person." },
	},
	// SHIELD: ingest caps — caps, label drops and the usage meter's daily counts.
	IngestCap: {
		export: { include: true, set: "ingest_caps", scope: "config", note: "Each daily cap or sampling setting: signal, service, limit, shares kept and whether errors are kept." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Settings; the creator and last editor are user ids." },
	},
	IngestLabelRule: {
		export: { include: true, set: "ingest_label_rules", scope: "config", note: "Each attribute taken off telemetry at ingest: signal, metric and attribute name." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Attribute names; the creator and last editor are user ids." },
	},
	IngestUsageDay: {
		export: { include: true, set: "ingest_usage_days", scope: "config", note: "Telemetry counted at ingest per day, signal and service: received, kept, capped, sampled and attributes dropped." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Counts per service name only." },
	},
	// SHIELD: trace funnels — saved funnels of the trace explorer.
	TraceFunnel: {
		export: { include: true, set: "trace_funnels", scope: "config", note: "Each saved trace funnel's name, steps (services, span names, attribute conditions, status) and whether it is shared." },
		deletion: { kind: "cascade", via: ["databaseConfig"] },
		person: { holds: false, reason: "Span filters people saved; they name services and attributes, not people the collector reports on. The creator is a user id." },
	},
	// SHIELD: behavior learning — learned traffic profiles, anomalies, behaviors, learning state and the opt-in to act.
	BehaviorProfile: {
		export: { include: false, reason: "Learned aggregates (rates per hour of week, value shares, transition counts) the engine relearns from traffic." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Aggregates per app, route, agent, kind of client or client network (a /24 or /48, never a full address)." },
	},
	BehaviorAnomaly: {
		export: { include: false, reason: "Windows the engine scored as unusual, with counts and factors; recomputed from traffic and aged out." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Counts per subject and client network (never a full address); who triaged it is a user id." },
	},
	BehaviorPattern: {
		export: { include: false, reason: "Behaviors the engine discovered in its own profiles, with their labels." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Schedules, sources and paths of apps, routes, agents and client networks; who labeled one is a user id." },
	},
	BehaviorLearnState: {
		export: { include: false, reason: "Where each environment's learning has got to and how its last run went." },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	BehaviorProtectSettings: {
		export: { include: false, reason: "One switch: whether anomaly rules may act by themselves." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: external firewalls — attached cloud firewalls and Shield360's entries on them.
	ExternalFirewall: {
		export: { include: false, reason: "A firewall's settings with its encrypted credential, which the export must not carry." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: ADMINS },
	},
	ExternalFirewallEnvironment: {
		export: { include: false, reason: "Which environments a firewall protects; meaningless without the firewall, which is not exported." },
		deletion: { kind: "cascade", via: ["firewall"] },
		person: noPerson,
	},
	ExternalFirewallEntry: {
		export: { include: false, reason: "Blocks Shield360 wrote to a customer's own firewall; operational state, not customer data." },
		deletion: { kind: "cascade", via: ["firewall"] },
		person: { holds: false, reason: "Blocked network addresses, ASNs and countries of attacking traffic, not people the collector reports on. The creator is a user id." },
	},
	// SHIELD: host agent (lib/platform/host-agent).
	HostAgent: {
		export: { include: false, reason: "Operational state each host reports again within a minute of enrolling; the decoy key is a secret." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Servers, nodes and desktops the customer runs; a host name is the machine's." },
	},
	HostDetection: {
		export: { include: false, reason: "Security telemetry about attacks on machines, kept at most 5,000 per host; the audit log carries every action taken." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Attacks on machines: process names, user ids and attacking addresses, not people the collector reports on." },
	},
	HostAction: {
		export: { include: false, reason: "Operational record of actions people asked hosts to take; the audit log carries who asked." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Only the id of the member who asked." },
	},
	HostBlockResult: {
		export: { include: false, reason: "Each host's outcome for a block (applied, failed, why); the block itself is in the block list and the audit log." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Block ids, statuses and reasons only." },
	},
	HostAgentSettings: {
		export: { include: false, reason: "Modes, thresholds and allow lists, set again in the console." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Only the id of the member who last saved it." },
	},
	// SHIELD: AI Defense phase 3 (lib/platform/rogue).
	AiDefenseSettings: {
		export: { include: false, reason: "Modes, thresholds and limits, set again in the console." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Only the id of the member who last saved it." },
	},
	AgentRogueScore: {
		export: { include: false, reason: "Scores recomputed as agents act, from decisions and gateway actions kept elsewhere." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "About agent identities; only the id of a member who marked one normal." },
	},
	AgentRogueScoreHistory: {
		export: { include: false, reason: "A score per agent over time, kept 30 days." },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	AgentContainment: {
		export: { include: false, reason: "Operational records of what automatic containment did to an agent; the audit trail keeps the decision." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "About agent identities; only ids of members who approved or released." },
	},
	AttackChain: {
		export: { include: false, reason: "Short-lived counts about clients attacking the environment; a chain quiet for an hour starts again." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Addresses of attacking clients, not people the collector reports on." },
	},
	// SHIELD: red team — the organization's switch, its verified hosts and the runs against them.
	RedTeamSettings: {
		export: { include: false, reason: "Whether red teaming is on and when it was last killed; set again in the console." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	RedTeamTarget: {
		export: { include: false, reason: "Hosts the organization verified as its own, with their verification tokens." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	RedTeamRun: {
		export: { include: false, reason: "Simulated attack runs (scope, steps, outcomes) and their encrypted signing key; operational records." },
		deletion: { kind: "cascade", via: ["target"] },
		person: { holds: false, reason: "Hosts, paths and outcomes of safe canary attacks; test accounts are named by label and username only, and only ids of the members who started or stopped a run." },
	},
	AiDefenseRun: {
		export: { include: false, reason: "When the environment's backstop last ran." },
		deletion: { kind: "explicit" },
		person: noPerson,
	},
	// SHIELD: Defend — the app-protection API.
	DefendApp: {
		export: { include: false, reason: "Which apps fetched the Defend policy and when: operational presence, refreshed every few minutes." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "App names and SDK versions only." },
	},
	DefendEvent: {
		export: { include: false, reason: "Short-lived operational records of what Defend decided about a client; aged out after 14 days." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "Addresses of clients that were blocked or hit a trap, with a path and reason codes; never a header, a body or a user name." },
	},
	DefendSettings: {
		export: { include: true, set: "defend_settings", scope: "config", note: "Each environment's Defend settings: what a trap hit does, for how long, the kill switch, and who last changed them (a user id)." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: uploads — upload protection.
	UploadProtectionSetting: {
		export: { include: true, set: "upload_protection_settings", scope: "config", note: "Each environment's and app's upload protection settings: policies, deep scan engines and own signatures, and who last changed them (a user id). The reputation provider's API key is never exported." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	UploadScannerStatus: {
		export: { include: false, reason: "The last status apps reported for their deep scan engines: operational, replaced on every report." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: "App names, engine names and statuses only." },
	},
	// SHIELD: account protection — per-tenant behavioral monitoring configuration.
	AccountProtectionConfig: {
		export: { include: true, set: "account_protection_config", scope: "config", note: "Per-environment account protection settings: learning windows, alert thresholds, and notification channel URLs (webhook, Teams, Slack, PagerDuty routing key). No credentials or secrets." },
		deletion: { kind: "explicit" },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: entity cost guardrails — per-entity sensitive data compliance policies.
	DataPolicy: {
		export: { include: true, set: "data_policies", scope: "config", note: "Per-entity sensitive data policies: entity type/value, default action, kind overrides. No secrets." },
		deletion: { kind: "cascade", via: ["organisation", "project"] },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: AI governance rules — model restrictions, spend limits, kill switches, usage quotas.
	governance_rule: {
		export: { include: true, set: "governance_rules", scope: "organisation", note: "AI governance rules: model restrictions, spend limits, kill switches, usage quotas. No secrets." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: ADMINS },
	},
	// SHIELD: MSP partner organisations.
	PartnerOrganization: {
		export: { include: true, set: "partner_organizations", scope: "organisation", note: "MSP partner branding and provisioning limits. No secrets." },
		deletion: { kind: "cascade", via: ["organisation"] },
		person: { holds: false, reason: ADMINS },
	},
} satisfies Record<Prisma.ModelName, ModelClass>;

export type ModelName = keyof typeof POSTGRES_MODELS;

export function classifyModel(name: string): ModelClass | null {
	return (POSTGRES_MODELS as Record<string, ModelClass>)[name] ?? null;
}
