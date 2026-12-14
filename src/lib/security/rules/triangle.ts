import type { LayerResult } from "./compile";

// SHIELD: the protection triangle — for one rule, which of Edge, in-app
// protection (RASP) and the SDK guard enforce it, and what a missing layer
// would add. Standalone Edge is first-class: a missing in-app layer is
// shown as what installing it adds, never as an error. Pure.

export type TriangleLayer = "edge" | "app" | "sdk_guard";
export type TriangleCoverage = { enforcing: TriangleLayer[]; reporting: TriangleLayer[]; addable: TriangleLayer[]; appsInstalled: boolean };

const on = (r: LayerResult | undefined) => r?.status === "enforced";
const reports = (r: LayerResult | undefined) => r?.status === "report_only";
const applies = (r: LayerResult | undefined) => !!r && r.status !== "not_applicable";

/** Coverage from a rule's compilation (compile.ts RuleCompilation). */
export function triangleCoverage(c: { edge?: LayerResult; rasp: LayerResult[]; sdkGuard?: LayerResult }): TriangleCoverage {
	const enforcing: TriangleLayer[] = [];
	const reporting: TriangleLayer[] = [];
	const addable: TriangleLayer[] = [];
	if (on(c.edge)) enforcing.push("edge");
	else if (reports(c.edge)) reporting.push("edge");
	const appsInstalled = c.rasp.length > 0;
	if (c.rasp.some(on)) enforcing.push("app");
	else if (c.rasp.some(reports)) reporting.push("app");
	else if (!appsInstalled) addable.push("app");
	if (on(c.sdkGuard)) enforcing.push("sdk_guard");
	else if (applies(c.sdkGuard)) addable.push("sdk_guard");
	return { enforcing, reporting, addable, appsInstalled };
}
