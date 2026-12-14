-- One-off charges on a subscription, such as extra usage bought after a plan's
-- limit ran out. They count as money spent on the day they were charged.
CREATE TABLE "subscription_charge" (
    "id" TEXT NOT NULL,
    "subscription_id" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "charged_at" TIMESTAMP(3) NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'extra_usage',
    "note" TEXT NOT NULL DEFAULT '',
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscription_charge_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "subscription_charge_subscription_id_charged_at_idx" ON "subscription_charge"("subscription_id", "charged_at");

ALTER TABLE "subscription_charge" ADD CONSTRAINT "subscription_charge_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "subscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;
