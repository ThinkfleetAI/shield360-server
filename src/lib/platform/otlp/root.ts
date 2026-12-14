import { Root } from "protobufjs/light";

import descriptor from "./descriptor.json";

// The OTLP protobuf definitions (opentelemetry-proto v1.11.0), loaded once
// from the descriptor generated out of the .proto files. The "light" build of
// protobufjs is enough: it reads a descriptor, it does not parse .proto text.

let cached: Root | undefined;

export function protoRoot(): Root {
	if (!cached) cached = Root.fromJSON(descriptor as Parameters<typeof Root.fromJSON>[0]);
	return cached;
}
