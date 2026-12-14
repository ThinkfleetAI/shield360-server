import { registerInFlightEvaluations } from "@/lib/platform/evaluation/in-flight";

// SHIELD: in-flight evaluation — imported for its effect by the OTLP ingest
// modules, so the tap is registered in the same bundle that delivers to it.
// Registering is idempotent; failing to register never fails ingest.
try {
	registerInFlightEvaluations();
} catch {
	// Ingest carries on without in-flight evaluation.
}
