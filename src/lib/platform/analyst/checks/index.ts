// The AI analyst's own checks: the plausibility auditor and the cost waste
// finder. The executive page reads the savings total through monthlySavings.

export { monthlySavings, checksStatus } from "./status";
export { runCheckScan } from "./scan";
export { runDueCheckScans } from "./schedule";
export { ALL_CHECKS } from "./registry";
