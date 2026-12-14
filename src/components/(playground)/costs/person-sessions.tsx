"use client";

import getMessage from "@/constants/messages";
import SessionsBehind, { type SessionRow } from "@/components/(playground)/costs/sessions-behind";
import type { FilterType } from "@/types/store/filter";

// The sessions behind a person's number on the Costs page: the general
// "sessions behind" section, scoped to one person. Kept as its own name
// because the report narrows to a person differently from how it opens a
// project, model or tool — the whole page re-runs for them.

export type PersonSessionRow = SessionRow;

export default function PersonSessions({ person, filter }: { person: string; filter: FilterType }) {
	const m = getMessage();
	return (
		<SessionsBehind
			id="spend-report-person-sessions"
			scope={{ user: person }}
			title={m.SPEND_REPORT_PERSON_SESSIONS_TITLE(person)}
			filter={filter}
		/>
	);
}
