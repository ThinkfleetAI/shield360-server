import { Window, ch, num, readCollector } from "@/lib/platform/collector/queries";
import { splitList } from "@/lib/platform/collector/ai-runtime-signals";
import { Subject, subjectWhere } from "@/lib/platform/collector/subject";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";

// SHIELD: AI in use on a computer or by a person, as the collector saw it in
// running processes: which applications reached an AI service (and the AI
// hostnames they contacted, where the collector saw them), and which had AI
// inference loaded on the device. Network observations hold only AI hosts,
// so nothing here is browsing.

export type AiSignalNetwork = {
	app: string;
	process: string;
	provider: string;
	/** api | app | endpoint */
	kind: string;
	hosts: string[];
	/** The provider came from a hostname, not only an address. */
	byHostname: boolean;
	samples: number;
	lastSeen: string;
};

export type AiSignalOnDevice = {
	app: string;
	process: string;
	runtimes: string[];
	modelFormats: string[];
	system: boolean;
	lastSeen: string;
};

export type AiSignals = { network: AiSignalNetwork[]; onDevice: AiSignalOnDevice[] };

const TOP = 50;

const listAggregate = (column: string, max: number) =>
	`arrayStringConcat(arraySlice(arrayDistinct(arrayFilter(v -> v != '', arrayFlatten(groupArray(splitByChar(',', ${column}))))), 1, ${max}), ',')`;

const text = (value: unknown) => (typeof value === "string" ? value : value == null ? "" : String(value));

export async function getAiSignals(window: Window, tenantId: string, subject: Subject = {}): Promise<AiSignals> {
	const scope = `${tenantPredicate(tenantId)} ${subjectWhere(subject)}`;
	const range = (column: string) => `${scope} AND ${column} >= ${ch(window.start)} AND ${column} <= ${ch(window.end)}`;
	const [network, onDevice] = await Promise.all([
		readCollector<Record<string, unknown>>(
			`SELECT provider, process, app_name, max(endpoint_kind) AS kind,
				${listAggregate("ai_hosts", 8)} AS hosts, max(attribution = 'hostname') AS by_hostname,
				sum(samples) AS samples, toString(max(last_seen)) AS last_seen
			FROM ${COLLECTOR_TABLES.networkObservations} FINAL
			WHERE ${range("last_seen")} AND provider != ''
			GROUP BY provider, process, app_name
			ORDER BY samples DESC LIMIT ${TOP}`,
			tenantId
		),
		readCollector<Record<string, unknown>>(
			`SELECT process, app_name, max(system_process) AS system_process,
				${listAggregate("runtimes", 16)} AS runtimes, ${listAggregate("model_formats", 8)} AS model_formats,
				toString(max(detected_at)) AS last_seen
			FROM ${COLLECTOR_TABLES.aiRuntimes} FINAL
			WHERE ${range("detected_at")} AND runtimes != ''
			GROUP BY process, app_name
			ORDER BY last_seen DESC LIMIT ${TOP}`,
			tenantId
		),
	]);
	return {
		network: network.map((row) => ({
			app: text(row.app_name) || text(row.process),
			process: text(row.process),
			provider: text(row.provider),
			kind: text(row.kind),
			hosts: splitList(row.hosts),
			byHostname: num(row.by_hostname) === 1,
			samples: num(row.samples),
			lastSeen: text(row.last_seen),
		})),
		onDevice: onDevice.map((row) => ({
			app: text(row.app_name) || text(row.process),
			process: text(row.process),
			runtimes: splitList(row.runtimes),
			modelFormats: splitList(row.model_formats),
			system: num(row.system_process) === 1,
			lastSeen: text(row.last_seen),
		})),
	};
}
