"use client";

import { Suspense } from "react";
import InvestigatePage from "@/components/(playground)/investigate/investigate-page";

// SHIELD: Investigate an issue — Engineering's page: describe a problem, Shield360 investigates it.
export default function EngineeringInvestigatePage() {
	return (
		<Suspense fallback={null}>
			<InvestigatePage workspace="engineering" path="/telemetry/investigate" />
		</Suspense>
	);
}
