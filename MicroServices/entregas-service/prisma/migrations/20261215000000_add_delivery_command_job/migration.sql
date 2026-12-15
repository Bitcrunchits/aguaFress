-- CreateEnum
CREATE TYPE "DeliveryJobStatus" AS ENUM ('PENDING', 'PROCESSING', 'RETRYING', 'COMPLETED', 'FAILED', 'DEAD_LETTER');

-- AlterTable
ALTER TABLE "DELIVERY" ADD COLUMN     "cliente_id" UUID NOT NULL;

-- CreateTable
CREATE TABLE "DELIVERY_COMMAND_JOB" (
    "id" UUID NOT NULL,
    "tracking_id" UUID NOT NULL,
    "job_id" VARCHAR(255) NOT NULL,
    "delivery_id" UUID NOT NULL,
    "vendedor_id" UUID NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "estado" "DeliveryEstado" NOT NULL,
    "notas" TEXT,
    "estado_anterior" "DeliveryEstado",
    "status" "DeliveryJobStatus" NOT NULL DEFAULT 'PENDING',
    "idempotency_key" VARCHAR(255) NOT NULL,
    "payload_fingerprint" VARCHAR(64) NOT NULL,
    "error_code" VARCHAR(100),
    "error_message" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DELIVERY_COMMAND_JOB_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DELIVERY_COMMAND_JOB_tracking_id_key" ON "DELIVERY_COMMAND_JOB"("tracking_id");

-- CreateIndex
CREATE UNIQUE INDEX "DELIVERY_COMMAND_JOB_job_id_key" ON "DELIVERY_COMMAND_JOB"("job_id");

-- CreateIndex
CREATE INDEX "DELIVERY_COMMAND_JOB_status_idx" ON "DELIVERY_COMMAND_JOB"("status");

-- CreateIndex
CREATE INDEX "DELIVERY_COMMAND_JOB_created_at_idx" ON "DELIVERY_COMMAND_JOB"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "DELIVERY_COMMAND_JOB_delivery_id_idempotency_key_key" ON "DELIVERY_COMMAND_JOB"("delivery_id", "idempotency_key");
