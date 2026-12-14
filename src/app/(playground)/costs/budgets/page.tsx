"use client";

import Budgets from "@/components/(playground)/costs/budgets";

// SHIELD: entity cost guardrails — Budgets as a first-class page (previously
// a tab of /costs). The component is unchanged; this route makes it reachable
// from the workspace menu.
export default function BudgetsRoute() {
	return <Budgets />;
}
