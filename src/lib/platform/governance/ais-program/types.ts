// SHIELD: NAIC AIS Program (AI Risk Evaluation Supplement v6.0, Exhibit B) —
// the shapes, limits and pure rules the routes, the page and the exporters
// share. Everything here is organisation-scoped: an insurer has one AIS
// Program, whatever its projects and environments.

export const AIS_PAGE_HREF = "/compliance/ais-program";

/** The written documents the program is made of: the program itself and the policies beside it. */
export const DOCUMENT_KINDS = [
	"program",
	"ai_use_policy",
	"acceptable_use",
	"vendor_procurement",
	"model_risk",
	"data_governance",
	"consumer_disclosure",
	"training",
	"other",
] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const DOCUMENT_STATUSES = ["draft", "adopted", "superseded", "retired"] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

/** Who approved a document, as Exhibit B item 1 and 2 ask. */
export const APPROVER_BODIES = ["board", "committee", "management"] as const;
export type ApproverBody = (typeof APPROVER_BODIES)[number];

export const DOCUMENT_EVENT_ACTIONS = ["created", "updated", "adopted", "reviewed", "superseded", "retired"] as const;
export type DocumentEventAction = (typeof DOCUMENT_EVENT_ACTIONS)[number];

export const COMMITTEE_KINDS = ["board", "board_committee", "management_committee", "working_group", "other"] as const;
export type CommitteeKind = (typeof COMMITTEE_KINDS)[number];

export const MEMBER_ROLES = ["chair", "member", "secretary", "advisor"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export const BOARD_REPORTING = ["monthly", "quarterly", "semiannual", "annual", "as_needed", "none"] as const;
export type BoardReporting = (typeof BOARD_REPORTING)[number];

/** Months between board reports, for "next report due"; null where there is no fixed cadence. */
export const BOARD_REPORTING_MONTHS: Record<BoardReporting, number | null> = {
	monthly: 1,
	quarterly: 3,
	semiannual: 6,
	annual: 12,
	as_needed: null,
	none: null,
};

export const PERSON_KINDS = ["accountable_role", "sme"] as const;
export type PersonKind = (typeof PERSON_KINDS)[number];

export const AIS_LIMITS = {
	title: 200,
	version: 40,
	text: 4000,
	short: 200,
	location: 1000,
	sections: 50,
	members: 50,
	reviewMonthsMin: 1,
	reviewMonthsMax: 60,
	documentsPerOrg: 500,
	committeesPerOrg: 50,
	peoplePerOrg: 500,
	programmesPerOrg: 100,
	answerText: 20_000,
	answerDocuments: 20,
	answerEvidence: 30,
	importBytes: 1_000_000,
	importRows: 5_000,
	importErrorsShown: 20,
} as const;

export const DAY_MS = 86_400_000;

/** A record id as Prisma makes them (cuid). */
export const isRecordId = (value: unknown): value is string => typeof value === "string" && /^[a-z0-9]{20,40}$/.test(value);

export type DocumentSection = { id: string; label: string; section: string; page: string };

export type DocumentEventView = {
	id: string;
	action: DocumentEventAction;
	approvedByBody: string;
	approvedByName: string;
	note: string;
	actorUserId: string | null;
	createdAt: string;
};

export type DocumentView = {
	id: string;
	seriesId: string;
	kind: DocumentKind;
	title: string;
	version: string;
	status: DocumentStatus;
	adoptedOn: string | null;
	approvedByBody: ApproverBody | "";
	approvedByName: string;
	approvedByCommitteeId: string | null;
	governs: string;
	reviewFrequencyMonths: number;
	nextReviewOn: string | null;
	lastReviewedOn: string | null;
	location: string;
	sections: DocumentSection[];
	/** due_soon: within 30 days; overdue: the next review day has passed. Only for an adopted document. */
	review: "ok" | "due_soon" | "overdue" | null;
	createdAt: string;
	updatedAt: string;
	events?: DocumentEventView[];
};

export type CommitteeMember = { name: string; title: string; role: MemberRole };

export type CommitteeView = {
	id: string;
	name: string;
	kind: CommitteeKind;
	charter: string;
	charterDocumentId: string | null;
	members: CommitteeMember[];
	meetingCadence: string;
	boardReporting: BoardReporting;
	lastBoardReportOn: string | null;
	nextBoardReportDue: string | null;
	reviews: { id: string; title: string; meetingDate: string; status: string; databaseConfigId: string }[];
	updatedAt: string;
};

export type PersonView = {
	id: string;
	kind: PersonKind;
	name: string;
	title: string;
	area: string;
	contact: string;
	committeeId: string | null;
	updatedAt: string;
};

export type TrainingView = {
	id: string;
	title: string;
	audience: string;
	description: string;
	documentId: string | null;
	prohibitedPracticesRef: string;
	frequencyMonths: number | null;
	completions: number;
	people: number;
	firstCompletedOn: string | null;
	lastCompletedOn: string | null;
	batches: { id: string; rows: number; importedAt: string }[];
	updatedAt: string;
};

export type FilingProfile = {
	companyLegalName: string;
	groupName: string;
	naicCompanyCode: string;
	naicGroupCode: string;
	contactName: string;
	contactTitle: string;
	contactEmail: string;
	contactPhone: string;
	updatedAt: string | null;
};

export const EMPTY_FILING_PROFILE: FilingProfile = {
	companyLegalName: "",
	groupName: "",
	naicCompanyCode: "",
	naicGroupCode: "",
	contactName: "",
	contactTitle: "",
	contactEmail: "",
	contactPhone: "",
	updatedAt: null,
};

export const dayKey = (d: Date | null | undefined): string | null => (d ? d.toISOString().slice(0, 10) : null);

/** Midnight UTC of a YYYY-MM-DD day. */
export const dayOf = (value: string): Date => new Date(`${value}T00:00:00.000Z`);

export const isDay = (value: unknown): value is string => {
	if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const d = dayOf(value);
	return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
};

/** The day `months` after `day`, clamped to the month's end (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(day: Date, months: number): Date {
	const y = day.getUTCFullYear();
	const m = day.getUTCMonth() + months;
	const target = new Date(Date.UTC(y, m, 1));
	const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
	return new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(day.getUTCDate(), last)));
}

export const startOfUtcDay = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

/** Where an adopted document stands against its next review day. */
export function reviewState(status: string, nextReviewOn: Date | null, now: Date): DocumentView["review"] {
	if (status !== "adopted" || !nextReviewOn) return null;
	const today = startOfUtcDay(now).getTime();
	if (nextReviewOn.getTime() < today) return "overdue";
	if (nextReviewOn.getTime() - today <= 30 * DAY_MS) return "due_soon";
	return "ok";
}

/** The day the next board report falls due, from the last one and the cadence. */
export function nextBoardReport(reporting: BoardReporting, last: Date | null): Date | null {
	const months = BOARD_REPORTING_MONTHS[reporting];
	if (!months || !last) return null;
	return addMonths(last, months);
}

/** How a trained person is matched across imports: the email, else the name, lower-cased and trimmed. */
export const personKeyOf = (person: string, email: string) => (email.trim() || person.trim()).toLowerCase().replace(/\s+/g, " ").slice(0, AIS_LIMITS.short);
