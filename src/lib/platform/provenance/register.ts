import { provenanceEnabled } from "@/lib/platform/provenance/enabled";
import { configureProvenanceQueue, enqueueProvenance } from "@/lib/platform/provenance/queue";
import { registerProvenanceSink } from "@/lib/platform/provenance/sink";
import { writeProvenance } from "@/lib/platform/provenance/writer";

// SHIELD: activity provenance — imported where ingest runs (the OTLP write
// path, the collector forwarder, collector events, the MCP gateway) so
// records assembled there are written. Not when the deployment's kill switch
// is set (PROVENANCE_ENABLED=false, enabled.ts): then no sink is registered
// and nothing is assembled. Otherwise each tenant's organisation setting
// decides, through its content policy. Records go to the pod's bounded background queue
// (queue.ts), never written on the ingest request. Importing it twice changes
// nothing.
if (provenanceEnabled()) {
	configureProvenanceQueue({ writer: writeProvenance });
	registerProvenanceSink(enqueueProvenance);
}
