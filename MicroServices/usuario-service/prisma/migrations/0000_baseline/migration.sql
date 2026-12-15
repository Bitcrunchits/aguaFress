-- CreateEnum
CREATE TYPE "TipoFactura" AS ENUM ('A', 'B', 'C');

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('super_admin', 'vendedor', 'cliente');

-- CreateEnum
CREATE TYPE "VendedorEstado" AS ENUM ('pendiente', 'activo', 'inactivo', 'bloqueado');

-- CreateTable
CREATE TABLE "AUDIT_LOG" (
    "id" UUID NOT NULL,
    "usuario_id" UUID,
    "target_id" UUID,
    "accion" VARCHAR(50) NOT NULL,
    "detalle" JSONB,
    "ip" VARCHAR(45),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AUDIT_LOG_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AUTH_USER" (
    "id" UUID NOT NULL,
    "email" VARCHAR(255) NOT NULL,
    "password" VARCHAR(255) NOT NULL,
    "role" "UserRole" NOT NULL,
    "refresh_token_hash" VARCHAR(64),
    "reset_token_hash" VARCHAR(64),
    "reset_token_expires" TIMESTAMP(3),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "is_verified" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AUTH_USER_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CLIENTE" (
    "id" UUID NOT NULL,
    "auth_user_id" UUID NOT NULL,
    "nombre" VARCHAR(100) NOT NULL,
    "apellido" VARCHAR(100) NOT NULL DEFAULT '',
    "dni" VARCHAR(20) NOT NULL DEFAULT '',
    "telefono" VARCHAR(20) NOT NULL DEFAULT '',
    "tipo_factura" "TipoFactura" NOT NULL DEFAULT 'B',
    "direccion_calle" VARCHAR(200) NOT NULL DEFAULT '',
    "direccion_numero" VARCHAR(20) NOT NULL DEFAULT '',
    "direccion_piso" VARCHAR(20),
    "direccion_referencia" VARCHAR(200),
    "direccion_barrio" VARCHAR(100),
    "direccion_ciudad" VARCHAR(100) NOT NULL DEFAULT '',
    "direccion_provincia" VARCHAR(100) NOT NULL DEFAULT '',
    "direccion_cp" VARCHAR(20),
    "misma_direccion_entrega" BOOLEAN NOT NULL DEFAULT true,
    "entrega_calle" VARCHAR(200),
    "entrega_numero" VARCHAR(20),
    "entrega_piso" VARCHAR(20),
    "entrega_referencia" VARCHAR(200),
    "entrega_barrio" VARCHAR(100),
    "entrega_ciudad" VARCHAR(100),
    "entrega_provincia" VARCHAR(100),
    "entrega_cp" VARCHAR(20),
    "latitud" DECIMAL(10,7),
    "longitud" DECIMAL(10,7),
    "vendedor_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CLIENTE_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LINK_INVITACION" (
    "id" UUID NOT NULL,
    "vendedor_id" UUID NOT NULL,
    "token" VARCHAR(50) NOT NULL,
    "activo" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LINK_INVITACION_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QR_CODE" (
    "id" UUID NOT NULL,
    "vendedor_id" UUID NOT NULL,
    "codigo" VARCHAR(50) NOT NULL,
    "activo" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QR_CODE_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RELACION_CARTERA" (
    "id" UUID NOT NULL,
    "vendedor_id" UUID NOT NULL,
    "cliente_id" UUID NOT NULL,
    "activo" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RELACION_CARTERA_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SUPER_ADMIN" (
    "id" UUID NOT NULL,
    "auth_user_id" UUID NOT NULL,
    "nombre" VARCHAR(100) NOT NULL,
    "apellido" VARCHAR(100),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SUPER_ADMIN_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VENDEDOR" (
    "id" UUID NOT NULL,
    "auth_user_id" UUID NOT NULL,
    "nombre" VARCHAR(100) NOT NULL,
    "apellido" VARCHAR(100) NOT NULL DEFAULT '',
    "dni" VARCHAR(8) NOT NULL DEFAULT '',
    "cuil" VARCHAR(15),
    "cuit" VARCHAR(15),
    "telefono" VARCHAR(20) NOT NULL DEFAULT '',
    "empresa" VARCHAR(255),
    "logo" VARCHAR(500),
    "estado" "VendedorEstado" NOT NULL,
    "ciudad_default" VARCHAR(100) NOT NULL DEFAULT '',
    "zona_entrega" VARCHAR(100),
    "qr_token" VARCHAR(50),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VENDEDOR_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AUDIT_LOG_created_at_idx" ON "AUDIT_LOG"("created_at" ASC);

-- CreateIndex
CREATE INDEX "AUDIT_LOG_usuario_id_idx" ON "AUDIT_LOG"("usuario_id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "AUTH_USER_email_key" ON "AUTH_USER"("email" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "CLIENTE_auth_user_id_key" ON "CLIENTE"("auth_user_id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "LINK_INVITACION_token_key" ON "LINK_INVITACION"("token" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "QR_CODE_codigo_key" ON "QR_CODE"("codigo" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "RELACION_CARTERA_vendedor_id_cliente_id_key" ON "RELACION_CARTERA"("vendedor_id" ASC, "cliente_id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "SUPER_ADMIN_auth_user_id_key" ON "SUPER_ADMIN"("auth_user_id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "VENDEDOR_auth_user_id_key" ON "VENDEDOR"("auth_user_id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "VENDEDOR_qr_token_key" ON "VENDEDOR"("qr_token" ASC);

-- AddForeignKey
ALTER TABLE "AUDIT_LOG" ADD CONSTRAINT "AUDIT_LOG_usuario_id_fkey" FOREIGN KEY ("usuario_id") REFERENCES "AUTH_USER"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CLIENTE" ADD CONSTRAINT "CLIENTE_auth_user_id_fkey" FOREIGN KEY ("auth_user_id") REFERENCES "AUTH_USER"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CLIENTE" ADD CONSTRAINT "CLIENTE_vendedor_id_fkey" FOREIGN KEY ("vendedor_id") REFERENCES "VENDEDOR"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LINK_INVITACION" ADD CONSTRAINT "LINK_INVITACION_vendedor_id_fkey" FOREIGN KEY ("vendedor_id") REFERENCES "VENDEDOR"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QR_CODE" ADD CONSTRAINT "QR_CODE_vendedor_id_fkey" FOREIGN KEY ("vendedor_id") REFERENCES "VENDEDOR"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RELACION_CARTERA" ADD CONSTRAINT "RELACION_CARTERA_cliente_id_fkey" FOREIGN KEY ("cliente_id") REFERENCES "CLIENTE"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RELACION_CARTERA" ADD CONSTRAINT "RELACION_CARTERA_vendedor_id_fkey" FOREIGN KEY ("vendedor_id") REFERENCES "VENDEDOR"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SUPER_ADMIN" ADD CONSTRAINT "SUPER_ADMIN_auth_user_id_fkey" FOREIGN KEY ("auth_user_id") REFERENCES "AUTH_USER"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VENDEDOR" ADD CONSTRAINT "VENDEDOR_auth_user_id_fkey" FOREIGN KEY ("auth_user_id") REFERENCES "AUTH_USER"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

