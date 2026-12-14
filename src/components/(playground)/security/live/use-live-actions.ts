"use client";

import { useRouter } from "next/navigation";
import { useCallback } from "react";
import { useAidActions, type AidActions } from "@/components/(playground)/security/ai-defense/use-aid-actions";
import { useSccActions, type SccActions } from "@/components/(playground)/security/command-center/use-scc-actions";

// SHIELD: live security views — the actions the live map, the stream and the
// actor view offer, all existing and permission-checked on the server: Block
// and Challenge a client network (the Security command center's actions
// route, onto the response rules' list that every Edge enforces), Open case
// and Build attack story (its cases route), and Contain an agent (the agent
// authorization kill switch). No new action path.

export type LiveActions = { scc: SccActions; aid: AidActions };

export function useLiveActions(done: () => void): LiveActions {
	const router = useRouter();
	const openCaseHref = useCallback((caseId: string, story: boolean) => router.push(story ? `/security/investigate?case=${encodeURIComponent(caseId)}` : `/cases?case=${encodeURIComponent(caseId)}`), [router]);
	const scc = useSccActions(done, openCaseHref);
	const aid = useAidActions(done);
	return { scc, aid };
}
