-- CreateEnum
CREATE TYPE "MetodoPago" AS ENUM ('contra_entrega');

-- CreateEnum
CREATE TYPE "OrderEstado" AS ENUM ('pendiente', 'confirmado', 'en_camino', 'entregado', 'cancelado', 'vencido');

-- CreateEnum
CREATE TYPE "OrderJobStatus" AS ENUM ('PENDING', 'PROCESSING', 'RETRYING', 'COMPLETED', 'FAILED', 'DEAD_LETTER');

-- CreateTable
CREATE TABLE "CART" (
    "id" UUID NOT NULL,
    "usuario_id" UUID NOT NULL,
    "vendedor_id" UUID NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "active_cart_key" VARCHAR(80),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CART_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CART_ITEM" (
    "id" UUID NOT NULL,
    "cart_id" UUID NOT NULL,
    "producto_id" UUID NOT NULL,
    "nombre" VARCHAR(255) NOT NULL,
    "cantidad" INTEGER NOT NULL,
    "precio_unitario" DECIMAL(10,2) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CART_ITEM_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ORDER" (
    "id" UUID NOT NULL,
    "pedido_numero" VARCHAR(20) NOT NULL,
    "usuario_id" UUID NOT NULL,
    "vendedor_id" UUID NOT NULL,
    "direccion_entrega" JSONB NOT NULL,
    "estado" "OrderEstado" NOT NULL,
    "metodo_pago" "MetodoPago" NOT NULL,
    "total_sin_iva" DECIMAL(10,2) NOT NULL,
    "iva" DECIMAL(10,2) NOT NULL,
    "total" DECIMAL(10,2) NOT NULL,
    "observaciones" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ORDER_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ORDER_COMMAND_JOB" (
    "id" UUID NOT NULL,
    "tracking_id" UUID NOT NULL,
    "job_id" VARCHAR(255) NOT NULL,
    "cliente_id" UUID NOT NULL,
    "vendedor_id" UUID,
    "idempotency_key" VARCHAR(255) NOT NULL,
    "payload_hash" VARCHAR(64) NOT NULL,
    "payload_body" JSONB NOT NULL,
    "status" "OrderJobStatus" NOT NULL DEFAULT 'PENDING',
    "order_id" UUID,
    "error_code" VARCHAR(100),
    "error_message" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ORDER_COMMAND_JOB_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ORDER_HISTORY" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "estado_anterior" "OrderEstado",
    "estado_nuevo" "OrderEstado" NOT NULL,
    "notas" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ORDER_HISTORY_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ORDER_ITEM" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "producto_id" UUID NOT NULL,
    "nombre" VARCHAR(255) NOT NULL,
    "cantidad" INTEGER NOT NULL,
    "precio_unitario" DECIMAL(10,2) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ORDER_ITEM_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PEDIDO_COUNTER" (
    "vendedor_id" UUID NOT NULL,
    "current_value" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PEDIDO_COUNTER_pkey" PRIMARY KEY ("vendedor_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CART_active_cart_key_key" ON "CART"("active_cart_key" ASC);

-- CreateIndex
CREATE INDEX "CART_expires_at_idx" ON "CART"("expires_at" ASC);

-- CreateIndex
CREATE INDEX "CART_usuario_id_idx" ON "CART"("usuario_id" ASC);

-- CreateIndex
CREATE INDEX "CART_vendedor_id_idx" ON "CART"("vendedor_id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "CART_ITEM_cart_id_producto_id_key" ON "CART_ITEM"("cart_id" ASC, "producto_id" ASC);

-- CreateIndex
CREATE INDEX "CART_ITEM_producto_id_idx" ON "CART_ITEM"("producto_id" ASC);

-- CreateIndex
CREATE INDEX "ORDER_created_at_idx" ON "ORDER"("created_at" ASC);

-- CreateIndex
CREATE INDEX "ORDER_estado_idx" ON "ORDER"("estado" ASC);

-- CreateIndex
CREATE INDEX "ORDER_usuario_id_idx" ON "ORDER"("usuario_id" ASC);

-- CreateIndex
CREATE INDEX "ORDER_vendedor_id_idx" ON "ORDER"("vendedor_id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ORDER_vendedor_id_pedido_numero_key" ON "ORDER"("vendedor_id" ASC, "pedido_numero" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ORDER_COMMAND_JOB_cliente_id_vendedor_id_idempotency_key_key" ON "ORDER_COMMAND_JOB"("cliente_id" ASC, "vendedor_id" ASC, "idempotency_key" ASC);

-- CreateIndex
CREATE INDEX "ORDER_COMMAND_JOB_created_at_idx" ON "ORDER_COMMAND_JOB"("created_at" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ORDER_COMMAND_JOB_job_id_key" ON "ORDER_COMMAND_JOB"("job_id" ASC);

-- CreateIndex
CREATE INDEX "ORDER_COMMAND_JOB_status_idx" ON "ORDER_COMMAND_JOB"("status" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ORDER_COMMAND_JOB_tracking_id_key" ON "ORDER_COMMAND_JOB"("tracking_id" ASC);

-- CreateIndex
CREATE INDEX "ORDER_HISTORY_created_at_idx" ON "ORDER_HISTORY"("created_at" ASC);

-- CreateIndex
CREATE INDEX "ORDER_HISTORY_estado_nuevo_idx" ON "ORDER_HISTORY"("estado_nuevo" ASC);

-- CreateIndex
CREATE INDEX "ORDER_ITEM_producto_id_idx" ON "ORDER_ITEM"("producto_id" ASC);

-- AddForeignKey
ALTER TABLE "CART_ITEM" ADD CONSTRAINT "CART_ITEM_cart_id_fkey" FOREIGN KEY ("cart_id") REFERENCES "CART"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ORDER_HISTORY" ADD CONSTRAINT "ORDER_HISTORY_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "ORDER"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ORDER_ITEM" ADD CONSTRAINT "ORDER_ITEM_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "ORDER"("id") ON DELETE CASCADE ON UPDATE CASCADE;

