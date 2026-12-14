// SHIELD: OpAMP instance ids are UUIDs (the supervisor mints UUIDv7). Every
// Fleet Hub route checks one before it reaches the OpAMP server.
export const INSTANCE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
