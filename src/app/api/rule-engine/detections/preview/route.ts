import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { DetectionRangeError } from "@/lib/platform/detections/evaluate";
import { parseDefinition, storedDefinition } from "@/lib/platform/detections/parse";
import { previewDefinition } from "@/lib/platform/detections/run";
import { DetectionError, assertSignalAccess, isRuleId, readDetectionJson, withDetectionScope } from "@/lib/platform/detections/scope";
import { PREVIEW_RANGES, type DetectionDefinition, type PreviewRange } from "@/lib/platform/detections/types";
import prisma from "@/lib/prisma";

export const dynamic = "force-dynamic";

// SHIELD: what a detection would have matched in the last 24 hours, 7 days or
// 30 days — a saved rule ({ ruleId }) or one being written ({ definition }).
// It evaluates exactly as the scan does, over more windows, and raises,
// records and changes nothing. The caller must be allowed to read every
// signal the definition reads.

const isRange = (v: unknown): v is PreviewRange => typeof v === "string" && Object.prototype.hasOwnProperty.call(PREVIEW_RANGES, v);

async function POSTHandler(request: Request) {
	const [bad, body] = await readDetectionJson(request);
	if (bad) return bad;
	return withDetectionScope(request, async (scope) => {
		const m = getMessage();
		const input = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
		const range = input.range ?? "24h";
		if (!isRange(range)) throw new DetectionError(m.DETECTION_ERRORS.bad_value, 400, { code: "bad_value", path: "range" });
		let definition: DetectionDefinition | null = null;
		if (input.ruleId !== undefined) {
			if (!isRuleId(input.ruleId)) throw new DetectionError(m.DETECTION_NOT_FOUND, 404);
			const row = await prisma.detectionRule.findFirst({ where: { id: input.ruleId, databaseConfigId: scope.databaseConfigId }, select: { definition: true } });
			if (!row) throw new DetectionError(m.DETECTION_NOT_FOUND, 404);
			definition = storedDefinition(row.definition);
			if (!definition) throw new DetectionError(m.DETECTION_ERROR_INVALID_STORED, 400);
		} else {
			const [err, parsed] = parseDefinition(input.definition);
			if (err || !parsed) throw new DetectionError(m.DETECTION_ERRORS[err?.code || "not_object"] || m.MALFORMED_INPUTS, 400, err || undefined);
			definition = parsed;
		}
		assertSignalAccess(scope, definition);
		try {
			return await previewDefinition(scope.databaseConfigId, definition, range);
		} catch (err) {
			if (err instanceof DetectionRangeError) throw new DetectionError(m.DETECTION_PREVIEW_RANGE_TOO_LONG, 400, { code: "range_too_long", path: "range" });
			throw new DetectionError(m.DETECTION_PREVIEW_FAILED, 502);
		}
	});
}

export const POST = withRouteAccess("collector.read", POSTHandler);
