"use client";

import BudgetOverrideRequest from "@/components/(playground)/costs/budget-override-request";

// SHIELD: budget enforcement — where the link in a warn, throttle or block
// message lands: one click to ask for a time-boxed override.
export default function BudgetOverrideRoute() {
	return <BudgetOverrideRequest />;
}
