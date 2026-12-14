import { EMAIL_THREATS_TABLE } from "@/lib/platform/email-security/table-details";
import migrationHelper from "./migration-helper";

const MIGRATION_ID = "create-email-threats";

export default async function CreateEmailThreatsMigration(databaseConfigId?: string) {
	const queries = [
		`
CREATE TABLE IF NOT EXISTS ${EMAIL_THREATS_TABLE} (
  database_config_id     String,
  connector_id           String,
  threat_id              String,
  detected_at            DateTime64(3, 'UTC'),
  message_id             String,
  internet_message_id    String,
  sender_address         String,
  sender_display_name    String,
  recipient_address      String,
  subject_hash           String    COMMENT 'SHA-256 of subject, never raw text',
  threat_type            Enum8(
    'phishing' = 1,
    'bec' = 2,
    'social_engineering' = 3,
    'credential_harvest' = 4,
    'impersonation' = 5,
    'spoofing' = 6
  ),
  severity               Enum8('low' = 1, 'medium' = 2, 'high' = 3, 'critical' = 4),
  confidence             Float32,
  signals                String    COMMENT 'JSON array of {name, weight, detail}',
  sender_domain          String,
  spf_result             String,
  dkim_result            String,
  dmarc_result           String,
  reply_to_mismatch      UInt8     DEFAULT 0,
  link_count             UInt16    DEFAULT 0,
  suspicious_link_count  UInt16    DEFAULT 0,
  has_attachment         UInt8     DEFAULT 0,
  status                 Enum8(
    'open' = 1,
    'acknowledged' = 2,
    'false_positive' = 3,
    'resolved' = 4,
    'quarantined' = 5
  ) DEFAULT 'open',
  resolved_by            String    DEFAULT '',
  resolved_at            Nullable(DateTime64(3, 'UTC')),
  resolution_note        String    DEFAULT '',
  synced_at              DateTime64(3, 'UTC') DEFAULT now64()
)
ENGINE = ReplacingMergeTree(synced_at)
PARTITION BY toYYYYMM(detected_at)
ORDER BY (database_config_id, threat_id)
TTL detected_at + INTERVAL 730 DAY
`,
	];

	return migrationHelper({ clickhouseMigrationId: MIGRATION_ID, databaseConfigId, queries });
}
