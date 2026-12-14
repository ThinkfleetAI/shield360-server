import { dataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { SIGN_IN_EVENTS_TABLE, ACCOUNT_ANOMALIES_TABLE } from "./table-details";
import { readBaseline } from "./baselines";
import type {
	AccountAnomaly,
	AccountBaseline,
	AnomalySeverity,
	AnomalyType,
	SignInEvent,
	AccountProtectionConfig,
} from "./types";

const chTime = (d: Date) => d.toISOString().replace("T", " ").replace("Z", "");

async function insertAnomalies(rows: Record<string, unknown>[], tenantId: string) {
	if (!rows.length) return;
	for (let i = 0; i < rows.length; i += 5000) {
		const { err } = await dataCollector(
			{ table: ACCOUNT_ANOMALIES_TABLE, values: rows.slice(i, i + 5000) },
			"insert",
			tenantId,
		);
		if (err) throw new Error(typeof err === "string" ? err : "ClickHouse insert failed");
	}
}

async function query<T>(sql: string, tenantId: string): Promise<T[]> {
	const { data, err } = await dataCollector({ query: sql }, "query", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse query failed");
	return (Array.isArray(data) ? data : []) as T[];
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
	const R = 6371;
	const dLat = ((lat2 - lat1) * Math.PI) / 180;
	const dLon = ((lon2 - lon1) * Math.PI) / 180;
	const a =
		Math.sin(dLat / 2) ** 2 +
		Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
	return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

type Detection = {
	anomalyType: AnomalyType;
	severity: AnomalySeverity;
	description: string;
	extra: Partial<AccountAnomaly>;
};

function detectNewIp(event: SignInEvent, baseline: AccountBaseline): Detection | null {
	if (!event.ipAddress || baseline.knownIps.includes(event.ipAddress)) return null;
	const sev: AnomalySeverity = baseline.isServiceAccount ? "critical" : "medium";
	return {
		anomalyType: "new_ip",
		severity: sev,
		description: `${event.upn} signed in from an IP address (${event.ipAddress}) not seen during the learning period.`,
		extra: { ipAddress: event.ipAddress },
	};
}

function detectNewCountry(event: SignInEvent, baseline: AccountBaseline): Detection | null {
	if (!event.country || baseline.knownCountries.includes(event.country)) return null;
	return {
		anomalyType: "new_country",
		severity: "high",
		description: `${event.upn} signed in from ${event.country}, a country not seen during the learning period.`,
		extra: { country: event.country, city: event.city },
	};
}

function detectNewDevice(event: SignInEvent, baseline: AccountBaseline): Detection | null {
	if (!event.deviceId || baseline.knownDevices.includes(event.deviceId)) return null;
	const sev: AnomalySeverity = baseline.isServiceAccount ? "high" : "low";
	return {
		anomalyType: "new_device",
		severity: sev,
		description: `${event.upn} signed in from device ${event.deviceName || event.deviceId}, not seen before.`,
		extra: { deviceId: event.deviceId },
	};
}

function detectUnusualTime(event: SignInEvent, baseline: AccountBaseline): Detection | null {
	const hour = event.timestamp.getUTCHours();
	const hist = baseline.hourHistogram;
	if (!hist.length || hist[hour] > 0) return null;
	const sev: AnomalySeverity = baseline.isServiceAccount ? "high" : "low";
	return {
		anomalyType: "unusual_time",
		severity: sev,
		description: `${event.upn} signed in at ${hour}:00 UTC, an hour with no activity during the learning period.`,
		extra: {},
	};
}

function detectServiceAccountDeviation(event: SignInEvent, baseline: AccountBaseline): Detection | null {
	if (!baseline.isServiceAccount) return null;
	const deviations: string[] = [];
	if (event.ipAddress && !baseline.knownIps.includes(event.ipAddress)) deviations.push(`new IP ${event.ipAddress}`);
	if (event.clientApp && !baseline.knownClientApps.includes(event.clientApp)) deviations.push(`new app ${event.clientApp}`);
	if (event.userAgent && !baseline.knownUserAgents.includes(event.userAgent)) deviations.push("new user agent");
	if (!deviations.length) return null;
	return {
		anomalyType: "service_account_deviation",
		severity: "critical",
		description: `Service account ${event.upn} deviated from its baseline: ${deviations.join(", ")}.`,
		extra: { ipAddress: event.ipAddress },
	};
}

type PreviousSignIn = {
	ip_address: string;
	country: string;
	city: string;
	latitude: number;
	longitude: number;
	timestamp: string;
};

async function detectImpossibleTravel(
	event: SignInEvent,
	tenantId: string,
	speedThresholdKph: number,
): Promise<Detection | null> {
	if (!event.latitude || !event.longitude) return null;
	const rows = await query<PreviousSignIn>(
		`SELECT ip_address, country, city, latitude, longitude, timestamp
		 FROM ${SIGN_IN_EVENTS_TABLE} FINAL
		 WHERE ${tenantPredicate(tenantId)}
		   AND upn = '${esc(event.upn)}'
		   AND outcome = 'success'
		   AND timestamp < '${chTime(event.timestamp)}'
		   AND latitude != 0
		 ORDER BY timestamp DESC LIMIT 1`,
		tenantId,
	);
	if (!rows.length) return null;
	const prev = rows[0];
	const dist = haversineKm(prev.latitude, prev.longitude, event.latitude, event.longitude);
	if (dist < 50) return null;
	const timeSec = (event.timestamp.getTime() - new Date(prev.timestamp).getTime()) / 1000;
	if (timeSec <= 0) return null;
	const speedKph = (dist / timeSec) * 3600;
	if (speedKph < speedThresholdKph) return null;
	return {
		anomalyType: "impossible_travel",
		severity: speedKph > 5000 ? "critical" : "high",
		description: `${event.upn} signed in from ${event.city || event.country} ${Math.round(dist)} km from the previous sign-in in ${prev.city || prev.country}, requiring ${Math.round(speedKph)} km/h travel speed.`,
		extra: {
			previousIp: prev.ip_address,
			previousCountry: prev.country,
			previousCity: prev.city,
			distanceKm: Math.round(dist),
			timeBetweenSeconds: Math.round(timeSec),
			ipAddress: event.ipAddress,
			country: event.country,
			city: event.city,
		},
	};
}

/**
 * Detect brute-force and lockout patterns for a UPN over a recent window.
 */
async function detectBruteForce(
	tenantId: string,
	upn: string,
	threshold: number,
	windowMinutes: number,
): Promise<Detection | null> {
	const rows = await query<{ failed: number }>(
		`SELECT countIf(outcome = 'failure' OR outcome = 'lockout') AS failed
		 FROM ${SIGN_IN_EVENTS_TABLE} FINAL
		 WHERE ${tenantPredicate(tenantId)}
		   AND upn = '${esc(upn)}'
		   AND timestamp >= now() - INTERVAL ${windowMinutes} MINUTE`,
		tenantId,
	);
	const failed = rows[0]?.failed || 0;
	if (failed < threshold) return null;
	return {
		anomalyType: "brute_force",
		severity: failed >= threshold * 2 ? "critical" : "high",
		description: `${upn} had ${failed} failed sign-in attempts in the last ${windowMinutes} minutes, exceeding the threshold of ${threshold}.`,
		extra: { failedCount: failed, windowMinutes },
	};
}

function anomalyId(event: SignInEvent, type: AnomalyType): string {
	const day = event.timestamp.toISOString().slice(0, 10);
	return `${type}:${event.upn}:${day}:${event.eventId.slice(0, 8)}`;
}

function toAnomalyRow(
	tenantId: string,
	event: SignInEvent,
	baseline: AccountBaseline,
	det: Detection,
): Record<string, unknown> {
	return {
		database_config_id: tenantId,
		anomaly_id: anomalyId(event, det.anomalyType),
		detected_at: chTime(event.timestamp),
		upn: event.upn,
		is_service_account: baseline.isServiceAccount ? 1 : 0,
		anomaly_type: det.anomalyType,
		severity: det.severity,
		sign_in_event_id: event.eventId,
		ip_address: det.extra.ipAddress || event.ipAddress,
		country: det.extra.country || event.country,
		city: det.extra.city || event.city,
		device_id: det.extra.deviceId || event.deviceId,
		previous_ip: det.extra.previousIp || "",
		previous_country: det.extra.previousCountry || "",
		previous_city: det.extra.previousCity || "",
		distance_km: det.extra.distanceKm || 0,
		time_between_seconds: det.extra.timeBetweenSeconds || 0,
		failed_count: det.extra.failedCount || 0,
		window_minutes: det.extra.windowMinutes || 0,
		description: det.description,
		baseline_snapshot: JSON.stringify({
			knownIps: baseline.knownIps.slice(0, 10),
			knownCountries: baseline.knownCountries,
			status: baseline.status,
		}),
		status: "open",
	};
}

export type DetectedAnomaly = {
	anomalyType: AnomalyType;
	severity: AnomalySeverity;
	upn: string;
	description: string;
	isServiceAccount: boolean;
	detectedAt: Date;
	ipAddress?: string;
	country?: string;
};

/**
 * Analyse recent sign-in events for a tenant, comparing each against
 * the learned baseline, and write detected anomalies.
 */
export async function detectAnomalies(
	tenantId: string,
	config: AccountProtectionConfig,
	since: Date,
): Promise<{ anomalies: number; detected: DetectedAnomaly[] }> {
	const tp = tenantPredicate(tenantId);
	const events = await query<Record<string, unknown>>(
		`SELECT * FROM ${SIGN_IN_EVENTS_TABLE} FINAL
		 WHERE ${tp} AND timestamp > '${chTime(since)}' AND upn != ''
		 ORDER BY timestamp ASC LIMIT 10000`,
		tenantId,
	);

	const anomalyRows: Record<string, unknown>[] = [];
	const detected: DetectedAnomaly[] = [];
	const checkedBrute = new Set<string>();

	for (const raw of events) {
		const event = parseSignInRow(raw);
		const baseline = await readBaseline(tenantId, event.upn);
		if (!baseline || baseline.status !== "active") continue;

		const detections: (Detection | null)[] = [
			detectNewIp(event, baseline),
			detectNewCountry(event, baseline),
			detectNewDevice(event, baseline),
			detectUnusualTime(event, baseline),
			detectServiceAccountDeviation(event, baseline),
		];

		const travel = await detectImpossibleTravel(event, tenantId, config.impossibleTravelSpeedKph);
		if (travel) detections.push(travel);

		if (!checkedBrute.has(event.upn)) {
			checkedBrute.add(event.upn);
			const brute = await detectBruteForce(tenantId, event.upn, config.bruteForceThreshold, config.bruteForceWindowMinutes);
			if (brute) detections.push(brute);
		}

		for (const det of detections) {
			if (!det) continue;
			anomalyRows.push(toAnomalyRow(tenantId, event, baseline, det));
			detected.push({
				anomalyType: det.anomalyType,
				severity: det.severity,
				upn: event.upn,
				description: det.description,
				isServiceAccount: baseline.isServiceAccount,
				detectedAt: event.timestamp,
				ipAddress: event.ipAddress || undefined,
				country: event.country || undefined,
			});
		}
	}

	await insertAnomalies(anomalyRows, tenantId);
	return { anomalies: anomalyRows.length, detected };
}

function parseSignInRow(row: Record<string, unknown>): SignInEvent {
	return {
		databaseConfigId: String(row.database_config_id || ""),
		connectorId: String(row.connector_id || ""),
		source: String(row.source || "local") as SignInEvent["source"],
		eventId: String(row.event_id || ""),
		timestamp: new Date(String(row.timestamp)),
		upn: String(row.upn || ""),
		email: String(row.email || ""),
		displayName: String(row.display_name || ""),
		outcome: String(row.outcome || "success") as SignInEvent["outcome"],
		failureReason: String(row.failure_reason || ""),
		ipAddress: String(row.ip_address || ""),
		country: String(row.country || ""),
		city: String(row.city || ""),
		latitude: Number(row.latitude || 0),
		longitude: Number(row.longitude || 0),
		userAgent: String(row.user_agent || ""),
		deviceId: String(row.device_id || ""),
		deviceName: String(row.device_name || ""),
		os: String(row.os || ""),
		browser: String(row.browser || ""),
		clientApp: String(row.client_app || ""),
		isInteractive: row.is_interactive !== 0,
		mfaSatisfied: row.mfa_satisfied === 1,
		riskLevel: String(row.risk_level || ""),
		riskDetail: String(row.risk_detail || ""),
		conditionalAccessStatus: String(row.conditional_access_status || ""),
		isServiceAccount: row.is_service_account === 1,
	};
}
