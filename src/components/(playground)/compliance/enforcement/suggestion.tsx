"use client";

/**
 * SHIELD: an AI analyst policy suggestion opened on Compliance → Policies
 * (?suggestion=&option=): once the environment's overrides have loaded, the
 * suggested overrides go into the environment's draft for the person to
 * review and save. Saving is the policy route's own, with its own permission
 * check and audit record.
 */

import { useEffect, useRef } from "react";
import type { EnforcementSettings } from "@/lib/platform/collector/enforcement-settings";
import { SuggestionBanner, useSuggestionPrefill } from "@/components/(playground)/analyst/suggestion-prefill";
import { useEnforcementPolicy } from "@/components/(playground)/compliance/enforcement/state";

export default function EnforcementSuggestion() {
	const prefill = useSuggestionPrefill<{ overrides?: EnforcementSettings }>();
	const { environment, fillEnvironmentDraft } = useEnforcementPolicy();
	const filled = useRef(false);
	useEffect(() => {
		if (filled.current || prefill.state !== "ready" || environment.state !== "ready" || !prefill.proposed.overrides) return;
		filled.current = true;
		fillEnvironmentDraft(prefill.proposed.overrides);
	}, [prefill, environment, fillEnvironmentDraft]);
	return <SuggestionBanner prefill={prefill} />;
}
