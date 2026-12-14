-- SHIELD: host agent — enrolled hosts, their detections, the actions people
-- ask of them, and the organization's response settings. Safe to run twice.

CREATE TABLE IF NOT EXISTS "host_agents" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "hostname" TEXT NOT NULL,
    "os" TEXT NOT NULL DEFAULT '',
    "arch" TEXT NOT NULL DEFAULT '',
    "kernel" TEXT NOT NULL DEFAULT '',
    "version" TEXT NOT NULL DEFAULT '',
    "node" TEXT NOT NULL DEFAULT '',
    "cluster" TEXT NOT NULL DEFAULT '',
    "sensor" TEXT NOT NULL DEFAULT 'unknown',
    "coverage" JSONB NOT NULL DEFAULT '{}',
    "fallback" TEXT NOT NULL DEFAULT '',
    "firewall" TEXT NOT NULL DEFAULT 'unknown',
    "pods" BOOLEAN NOT NULL DEFAULT false,
    "listening" JSONB NOT NULL DEFAULT '[]',
    "decoys" JSONB NOT NULL DEFAULT '{}',
    "actions" JSONB NOT NULL DEFAULT '[]',
    "stats" JSONB NOT NULL DEFAULT '{}',
    "decoy_key" TEXT NOT NULL,
    "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_heartbeat_at" TIMESTAMP(3),
    CONSTRAINT "host_agents_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "host_agents_device_id_key" ON "host_agents"("device_id");
CREATE INDEX IF NOT EXISTS "host_agents_database_config_id_idx" ON "host_agents"("database_config_id");

CREATE TABLE IF NOT EXISTS "host_detections" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "host_agent_id" TEXT NOT NULL,
    "agent_detection_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "process" JSONB,
    "remote" TEXT,
    "remote_port" INTEGER,
    "local_port" INTEGER,
    "file" TEXT,
    "category" TEXT,
    "peer" TEXT,
    "decoy" TEXT,
    "evidence" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "score" JSONB,
    "action" JSONB,
    "status" TEXT NOT NULL DEFAULT 'open',
    "resolved_at" TIMESTAMP(3),
    "resolved_by_user_id" TEXT,
    "block_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "host_detections_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "host_detections_host_agent_id_agent_detection_id_key" ON "host_detections"("host_agent_id", "agent_detection_id");
CREATE INDEX IF NOT EXISTS "host_detections_database_config_id_at_idx" ON "host_detections"("database_config_id", "at");
CREATE INDEX IF NOT EXISTS "host_detections_host_agent_id_at_idx" ON "host_detections"("host_agent_id", "at");

CREATE TABLE IF NOT EXISTS "host_actions" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "host_agent_id" TEXT NOT NULL,
    "detection_id" TEXT,
    "kind" TEXT NOT NULL,
    "target" JSONB NOT NULL DEFAULT '{}',
    "ttl_minutes" INTEGER NOT NULL DEFAULT 60,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reason" TEXT,
    "expires_at" TIMESTAMP(3),
    "requested_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "host_actions_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "host_actions_host_agent_id_status_idx" ON "host_actions"("host_agent_id", "status");
CREATE INDEX IF NOT EXISTS "host_actions_database_config_id_created_at_idx" ON "host_actions"("database_config_id", "created_at");

CREATE TABLE IF NOT EXISTS "host_agent_settings" (
    "organisation_id" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'monitor',
    "threshold" DOUBLE PRECISION NOT NULL DEFAULT 0.9,
    "actions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "ttl_minutes" INTEGER NOT NULL DEFAULT 60,
    "allow_processes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allow_addresses" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "management_addresses" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "capture_args" BOOLEAN NOT NULL DEFAULT true,
    "honeypots" BOOLEAN NOT NULL DEFAULT false,
    "decoy_ports" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "fan_out" BOOLEAN NOT NULL DEFAULT true,
    "updated_by_user_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "host_agent_settings_pkey" PRIMARY KEY ("organisation_id")
);
