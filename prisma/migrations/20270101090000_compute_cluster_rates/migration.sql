-- SHIELD: compute cost — a project's own rate and bill project per cluster.
CREATE TABLE "compute_cluster_rates" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "cluster" TEXT NOT NULL,
    "cpu_core_hour" DOUBLE PRECISION,
    "mem_gib_hour" DOUBLE PRECISION,
    "bill_project" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "compute_cluster_rates_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "compute_cluster_rates_database_config_id_cluster_key" ON "compute_cluster_rates"("database_config_id", "cluster");
