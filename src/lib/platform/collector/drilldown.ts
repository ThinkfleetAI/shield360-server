import { Window, bucketExpression, bucketOf, readCollector } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { Subject, quote, subjectWhere } from "@/lib/platform/collector/subject";
import { tenantPredicate } from "@/lib/platform/collector/tenant";

// Opening up a row on the Visibility overview.
//
// The overview answers "what is being used"; this answers the next question,
// which is always "by whom, on what, and when". Same four dimensions
// everywhere — person, machine, a related dimension, and time — so a reader
// learns the shape once.
//
// Unlike ids, these values are names people chose: a project called
// `o'brien-migration` is perfectly ordinary. They are escaped for the query
// rather than validated against a shape, because rejecting an apostrophe would
// be rejecting the data.

export type DrilldownKind = "model" | "project" | "tool" | "repository" | "app" | "service";

export type DrilldownRequest = {
	kind: DrilldownKind;
	/** The row that was clicked: a model, project, application or service. */
	value: string;
	/** Models are identified by tool as well, since two tools can use one model. */
	tool?: string;
};

export type DrilldownSlice = { label: string; primary: number; secondary?: number };

export type Drilldown = {
	kind: DrilldownKind;
	value: string;
	tool?: string;
	/** What the primary number in each slice means. */
	unit: "responses" | "hours";
	headline: {
		responses: number;
		outputTokens: number;
		inputTokens: number;
		cacheReadTokens: number;
		hours: number;
		machines: number;
		people: number;
	};
	byPerson: DrilldownSlice[];
	byMachine: DrilldownSlice[];
	/** Models for a project, projects for a model, nothing for time-based rows. */
	related: { title: string; rows: DrilldownSlice[] };
	overTime: { bucket: string; value: number }[];
};

// Kept exported from here for existing callers.
export { quote };

function ch(date: Date) {
	return `parseDateTimeBestEffort('${date.toISOString().slice(0, 19).replace("T", " ")}')`;
}

const num = (value: unknown) => {
	const n = Number(value);
	return Number.isFinite(n) ? n : 0;
};

function slices(rows: Record<string, unknown>[]): DrilldownSlice[] {
	return rows.map((row) => ({
		label: String(row.label ?? "") || "—",
		primary: num(row.primary),
		secondary: row.secondary === undefined ? undefined : num(row.secondary),
	}));
}


/** Where clause identifying the clicked row, beyond tenant and time. */
function subjectFilter(request: DrilldownRequest): string {
	switch (request.kind) {
		case "model":
			return request.tool
				? `model = ${quote(request.value)} AND tool = ${quote(request.tool)}`
				: `model = ${quote(request.value)}`;
		case "project":
			return `project = ${quote(request.value)}`;
		// SHIELD: the Costs page opens its tool and repository rows too.
		case "tool":
			return `tool = ${quote(request.value)}`;
		case "repository":
			return `repository = ${quote(request.value)}`;
		case "app":
			return `app_name = ${quote(request.value)}`;
		case "service":
			return `service = ${quote(request.value)}`;
	}
}

type Shape = {
	table: string;
	timeColumn: string;
	unit: "responses" | "hours";
	/** Primary measure per group. */
	measure: string;
	relatedTitle: string;
	relatedColumn: string | null;
};

function shapeFor(kind: DrilldownKind): Shape {
	switch (kind) {
		case "model":
			return {
				table: COLLECTOR_TABLES.usage,
				timeColumn: "timestamp",
				unit: "responses",
				measure: "count()",
				relatedTitle: "Projects",
				relatedColumn: "project",
			};
		case "project":
			return {
				table: COLLECTOR_TABLES.usage,
				timeColumn: "timestamp",
				unit: "responses",
				measure: "count()",
				relatedTitle: "Models",
				relatedColumn: "model",
			};
		// SHIELD: a tool or repository relates to the models used through it.
		case "tool":
		case "repository":
			return {
				table: COLLECTOR_TABLES.usage,
				timeColumn: "timestamp",
				unit: "responses",
				measure: "count()",
				relatedTitle: "Models",
				relatedColumn: "model",
			};
		case "app":
			return {
				table: COLLECTOR_TABLES.appActivity,
				timeColumn: "timestamp",
				unit: "hours",
				measure: "sum(seconds) / 3600",
				relatedTitle: "",
				relatedColumn: null,
			};
		case "service":
			return {
				table: COLLECTOR_TABLES.siteActivity,
				timeColumn: "timestamp",
				unit: "hours",
				measure: "sum(seconds) / 3600",
				relatedTitle: "",
				relatedColumn: null,
			};
	}
}

const TOP_N = 10;

/**
 * One row of the overview, opened up.
 *
 * Every query is scoped by tenant through `readCollector`, which refuses a
 * query whose text does not carry the predicate.
 */
export async function getDrilldown(
	window: Window,
	tenantId: string,
	request: DrilldownRequest,
	subject: Subject = {},
	zone = "UTC"
): Promise<Drilldown> {
	const shape = shapeFor(request.kind);
	const scope = tenantPredicate(tenantId);
	const where = `${scope}
			AND ${shape.timeColumn} >= ${ch(window.start)} AND ${shape.timeColumn} <= ${ch(window.end)}
			AND ${subjectFilter(request)}
			${subjectWhere(subject)}`;
	const usage = shape.unit === "responses";
	const { interval, label } = bucketOf(window);

	const headlineQuery = usage
		? `
		SELECT
			count() AS responses,
			sum(output_tokens) AS output_tokens,
			sum(input_tokens) AS input_tokens,
			sum(cache_read_tokens) AS cache_read_tokens,
			0 AS hours,
			uniqExact(collector_id) AS machines,
			uniqExactIf(user_name, user_name != '') AS people
		FROM ${shape.table} FINAL
		WHERE ${where}`
		: `
		SELECT
			0 AS responses,
			0 AS output_tokens,
			0 AS input_tokens,
			0 AS cache_read_tokens,
			sum(seconds) / 3600 AS hours,
			uniqExact(collector_id) AS machines,
			uniqExactIf(user_name, user_name != '') AS people
		FROM ${shape.table} FINAL
		WHERE ${where}`;

	const byQuery = (column: string, withTokens: boolean) => `
		SELECT
			${column} AS label,
			${shape.measure} AS primary
			${withTokens && usage ? ", sum(output_tokens) AS secondary" : ""}
		FROM ${shape.table} FINAL
		WHERE ${where} AND ${column} != ''
		GROUP BY label
		ORDER BY primary DESC
		LIMIT ${TOP_N}`;

	const overTimeQuery = `
		SELECT
			${bucketExpression(shape.timeColumn, interval, label, zone)} AS bucket,
			${shape.measure} AS value
		FROM ${shape.table} FINAL
		WHERE ${where}
		GROUP BY bucket
		ORDER BY bucket ASC`;

	const [headlineRows, personRows, machineRows, relatedRows, timeRows] =
		await Promise.all([
			readCollector<Record<string, unknown>>(headlineQuery, tenantId),
			readCollector<Record<string, unknown>>(byQuery("user_name", true), tenantId),
			readCollector<Record<string, unknown>>(byQuery("host_name", true), tenantId),
			shape.relatedColumn
				? readCollector<Record<string, unknown>>(
						byQuery(shape.relatedColumn, true),
						tenantId
					)
				: Promise.resolve([]),
			readCollector<Record<string, unknown>>(overTimeQuery, tenantId),
		]);

	const headline = headlineRows[0] || {};
	return {
		kind: request.kind,
		value: request.value,
		tool: request.tool,
		unit: shape.unit,
		headline: {
			responses: num(headline.responses),
			outputTokens: num(headline.output_tokens),
			inputTokens: num(headline.input_tokens),
			cacheReadTokens: num(headline.cache_read_tokens),
			hours: num(headline.hours),
			machines: num(headline.machines),
			people: num(headline.people),
		},
		byPerson: slices(personRows),
		byMachine: slices(machineRows),
		related: { title: shape.relatedTitle, rows: slices(relatedRows) },
		overTime: timeRows.map((row) => ({
			bucket: String(row.bucket ?? ""),
			value: num(row.value),
		})),
	};
}
