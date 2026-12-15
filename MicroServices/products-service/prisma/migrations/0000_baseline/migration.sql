-- CreateTable
CREATE TABLE "CATEGORIA" (
    "id" UUID NOT NULL,
    "nombre" VARCHAR(255) NOT NULL,
    "orden" INTEGER NOT NULL DEFAULT 0,
    "activo" BOOLEAN NOT NULL DEFAULT true,
    "vendedor_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CATEGORIA_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MARCA" (
    "id" UUID NOT NULL,
    "nombre" VARCHAR(255) NOT NULL,
    "activo" BOOLEAN NOT NULL DEFAULT true,
    "vendedor_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MARCA_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PRODUCTO" (
    "id" UUID NOT NULL,
    "nombre" VARCHAR(255) NOT NULL,
    "descripcion" TEXT,
    "precio_sin_iva" DECIMAL(10,2) NOT NULL,
    "precio_final" DECIMAL(10,2) NOT NULL,
    "imagen" VARCHAR(500),
    "stock" INTEGER NOT NULL DEFAULT 0,
    "activo" BOOLEAN NOT NULL DEFAULT true,
    "mostrar_precio" BOOLEAN NOT NULL DEFAULT true,
    "porcentaje_iva" DECIMAL(5,2) NOT NULL DEFAULT 21.00,
    "porcentaje_impuestos" DECIMAL(5,2) NOT NULL DEFAULT 0.00,
    "vendedor_id" UUID NOT NULL,
    "categoria_id" UUID,
    "marca_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PRODUCTO_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CATEGORIA_vendedor_id_activo_idx" ON "CATEGORIA"("vendedor_id" ASC, "activo" ASC);

-- CreateIndex
CREATE INDEX "CATEGORIA_vendedor_id_idx" ON "CATEGORIA"("vendedor_id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "CATEGORIA_vendedor_id_nombre_key" ON "CATEGORIA"("vendedor_id" ASC, "nombre" ASC);

-- CreateIndex
CREATE INDEX "idx_categoria_vendedor" ON "CATEGORIA"("vendedor_id" ASC);

-- CreateIndex
CREATE INDEX "idx_categoria_vendedor_activo" ON "CATEGORIA"("vendedor_id" ASC, "activo" ASC);

-- CreateIndex
CREATE INDEX "MARCA_vendedor_id_activo_idx" ON "MARCA"("vendedor_id" ASC, "activo" ASC);

-- CreateIndex
CREATE INDEX "MARCA_vendedor_id_idx" ON "MARCA"("vendedor_id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "MARCA_vendedor_id_nombre_key" ON "MARCA"("vendedor_id" ASC, "nombre" ASC);

-- CreateIndex
CREATE INDEX "idx_marca_vendedor" ON "MARCA"("vendedor_id" ASC);

-- CreateIndex
CREATE INDEX "idx_marca_vendedor_activo" ON "MARCA"("vendedor_id" ASC, "activo" ASC);

-- CreateIndex
CREATE INDEX "PRODUCTO_categoria_id_idx" ON "PRODUCTO"("categoria_id" ASC);

-- CreateIndex
CREATE INDEX "PRODUCTO_marca_id_idx" ON "PRODUCTO"("marca_id" ASC);

-- CreateIndex
CREATE INDEX "PRODUCTO_vendedor_id_activo_idx" ON "PRODUCTO"("vendedor_id" ASC, "activo" ASC);

-- CreateIndex
CREATE INDEX "PRODUCTO_vendedor_id_idx" ON "PRODUCTO"("vendedor_id" ASC);

-- CreateIndex
CREATE INDEX "idx_producto_categoria" ON "PRODUCTO"("categoria_id" ASC);

-- CreateIndex
CREATE INDEX "idx_producto_marca" ON "PRODUCTO"("marca_id" ASC);

-- CreateIndex
CREATE INDEX "idx_producto_vendedor" ON "PRODUCTO"("vendedor_id" ASC);

-- CreateIndex
CREATE INDEX "idx_producto_vendedor_activo" ON "PRODUCTO"("vendedor_id" ASC, "activo" ASC);

-- AddForeignKey
ALTER TABLE "PRODUCTO" ADD CONSTRAINT "PRODUCTO_categoria_id_fkey" FOREIGN KEY ("categoria_id") REFERENCES "CATEGORIA"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PRODUCTO" ADD CONSTRAINT "PRODUCTO_marca_id_fkey" FOREIGN KEY ("marca_id") REFERENCES "MARCA"("id") ON DELETE SET NULL ON UPDATE CASCADE;

