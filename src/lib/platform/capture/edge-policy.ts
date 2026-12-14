import { type ContentCaptureSettings, storesCredentials } from "@/lib/platform/capture/model";

// SHIELD: content capture — the edgeCapture section of the platform policy
// Edge instances read (GET /api/collector/device/policy, kind "edge"; read by
// cli/internal/edge/platform_capture.go). Absent while capture is off, so the
// answer (and its ETag) is unchanged for every environment that never opted
// in, and Edge then captures nothing. Edge only uses it to avoid sending what
// ingest would drop: ingest applies the setting again whatever Edge sends.

export type EdgeCapturePolicy = {
	mode: Exclude<ContentCaptureSettings["mode"], "off">;
	samplePercent: number;
	bodyBytes: number;
	/** False: Edge replaces credential header values before sending (ingest scrubs the rest). */
	credentials: boolean;
};

export function edgeCapturePolicy(settings: ContentCaptureSettings): EdgeCapturePolicy | undefined {
	if (settings.mode === "off") return undefined;
	return { mode: settings.mode, samplePercent: settings.samplePercent, bodyBytes: settings.bodyBytes, credentials: storesCredentials(settings) };
}
