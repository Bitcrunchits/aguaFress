// ─── usuario-service (módulo users) ───
// Puertos: 3001 (mismo MS que auth)
// Base de datos: PostgreSQL (schema: users)
//
// Este módulo maneja: perfil, cartera de clientes, QR de invitación.

import { TipoFactura, UserRole, VendedorEstado } from '../enums';
import type { ProductResponse } from './products.dto';

// ─── Listado de usuarios (admin) ───

import type { DireccionEntrega, PaginatedResponse, PaginationRequest } from './common.dto';

export interface UserListFilters extends PaginationRequest {
  role?: UserRole;
  search?: string;
  activo?: boolean;
}

export interface UserListItem {
  id: string;
  email: string;
  nombre?: string;
  apellido?: string;
  role: UserRole;
  isActive: boolean;
  telefono?: string;
  createdAt: string;
}

export type UserListResponse = PaginatedResponse<UserListItem>;

// ─── Proveedores del cliente (mobile/provider selection) ───

/**
 * V1 compatibility response for the cliente's default vendedor.
 *
 * Multi-provider flows MUST NOT treat this DTO as the full provider list.
 * Use `ClienteProvidersResponse.providers`, sourced from active
 * `RELACION_CARTERA` rows, when mobile needs provider selection.
 */
export interface MiVendedorResponse {
  id: string;
  nombre: string;
  apellido?: string;
  empresa?: string;
  logo?: string;
  telefono?: string;
  ciudad?: string;
}

/** Provider option available to a cliente through active RELACION_CARTERA. */
export interface ClienteProviderResponse extends MiVendedorResponse {
  /** True when this provider matches CLIENTE.vendedor_id default/V1 compatibility pointer. */
  isDefault: boolean;
}

/**
 * Provider list for cliente mobile selection.
 *
 * Auth identity remains JWT-derived (`userId`/`role`). The selected provider is
 * the domain `vendedorId` used to scope catalog, cart, and order flows.
 */
export interface ClienteProvidersResponse {
  providers: readonly ClienteProviderResponse[];
  /** Default provider pointer from CLIENTE.vendedor_id, when still active. */
  defaultVendedorId?: string;
  /** True when multiple active providers exist and mobile must ask the user to choose. */
  requiresSelection: boolean;
}

export interface SelectClienteProviderRequest {
  /** Domain VENDEDOR.id selected by the cliente; never an auth userId. */
  vendedorId: string;
}

export interface SelectClienteProviderResponse {
  selectedProvider: ClienteProviderResponse;
}

// ─── Aceptación de invitación de un cliente existente ───

/**
 * Body for `auth.accept_invitation` (rol `cliente`, autenticado).
 *
 * Identity comes from the JWT (`userId`/`role`); the body carries ONLY the
 * generic invitation token — never a `userId` nor an `email`.
 */
export interface AcceptInvitationRequest {
  /** Token del link de invitación genérico del vendedor. */
  token: string;
}

/**
 * Result of accepting a vendor invitation: the cliente's updated provider list,
 * reusing the `ClienteProvidersResponse` shape (`providers`, `defaultVendedorId`,
 * `requiresSelection`).
 */
export interface AcceptInvitationResponse extends ClienteProvidersResponse {}

// ─── Perfiles ───

export interface UserProfile {
  id: string;
  email: string;
  /** Nombre (puede ser el nombre completo si apellido no está definido) */
  nombre?: string;
  /** Apellido (opcional — en MVP se completa después del registro) */
  apellido?: string;
  role: UserRole;
  telefono?: string;
  isActive: boolean;
  /**
   * Perfil específico según el rol.
   * - VENDEDOR → VendedorProfile (empresa, qrCode, linkPublico, etc.)
   * - CLIENTE → ClienteProfile (dni, tipoFactura, etc.)
   * Hacer narrowing: `if (profile && 'empresa' in profile)`
   */
  profile?: VendedorProfile | ClienteProfile;
}

export interface VendedorProfile {
  nombre?: string;
  apellido?: string;
  empresa?: string;
  logo?: string;
  estado: VendedorEstado;
  qrCode?: string;
  linkPublico?: string;
  /** Nombre de ciudad/localidad por defecto para entregas */
  ciudadDefault?: string;
  /** Zona de entrega/sector (texto libre — ej: 'Villa Crespo', 'Norte') */
  zonaEntrega?: string;
}

/**
 * Extends `VendedorProfile` (OCP) with the identity/contact fields that the
 * deployed `vendedores.profile` raw row exposes but the base read model does
 * not. `VendedorProfile` stays closed to modification.
 */
export interface VendedorProfileV2DTO extends VendedorProfile {
  dni?: string;
  cuil?: string;
  cuit?: string;
  telefono?: string;
}

export interface ClienteProfile {
  nombre?: string;
  apellido?: string;
  telefono?: string;
  dni?: string;
  tipoFactura?: TipoFactura;
  direccionFacturacion?: string;
  direccionEntrega?: DireccionEntrega;
}

// ─── Actualización de perfil ───

export interface UpdateProfileRequest {
  nombre?: string;
  apellido?: string;
  telefono?: string;
  address?: {
    calle?: string;
    numero?: string;
    pisoDepto?: string;
    referencia?: string;
    /** Nombre de barrio libre — NO es id. No existe tabla barrios en MVP */
    barrio?: string;
    ciudad?: string;
    provincia?: string;
    codigoPostal?: string;
    latitude?: number;
    longitude?: number;
  };
}

/**
 * Extends `UpdateProfileRequest` (OCP) to add the invoicing type without
 * modifying the existing DTO. `UpdateProfileRequest` stays closed.
 */
export interface UpdateProfileV2Request extends UpdateProfileRequest {
  tipoFactura?: TipoFactura;
}

// ─── Cartera de clientes (asignación admin → vendedor) ───

export interface AsignarVendedorRequest {
  clienteId: string;
  vendedorId: string;
}

export interface AsignarVendedorResponse {
  clienteId: string;
  vendedorId: string;
  updated: boolean;
}

// ─── Responses simplificados para listas ───

export interface ClienteResponse {
  id: string;
  nombre: string;
  apellido?: string;
  /** Representación en una línea de la dirección (NO es DireccionEntrega completo) */
  address?: string;
  telefono?: string;
  tipoFactura?: TipoFactura;
}

/**
 * List item for the vendedor's own cartera (`GET /api/v1/clientes/cartera`).
 * Read-only in this phase: only the fields the list renders are consumed, so
 * the raw row's snake_case fields, `_count.cartera` and `vendedor` are ignored.
 */
export interface VendedorClienteItem {
  id: string;
  nombre: string;
  apellido?: string;
  telefono?: string;
}

/**
 * Extends `VendedorClienteItem` (OCP) with the owning AUTH_USER identity that
 * the raw `clientes.cartera` row exposes but the base read model discards.
 * `VendedorClienteItem` stays closed to modification.
 */
export interface VendedorClienteItemV2 extends VendedorClienteItem {
  /** V1 compatibility: auth-user id (`clienteUserId` / AUTH_USER.id, JWT sub), not CLIENTE.id — used to join order.clienteId. */
  clienteUserId: string;
}

export interface VendedorResponse {
  id: string;
  nombre: string;
  apellido?: string;
  empresa?: string;
  email?: string;
  telefono?: string;
  ciudad?: string;
  estado?: VendedorEstado;
}

// ─── Registro de clientes ───

export interface RegisterClientRequest {
  /** Token del link de invitación (solo para registro vía link) */
  token?: string;
  nombre: string;
  apellido?: string;
  email: string;
  /** Confirmación de email — debe coincidir con email */
  emailConfirmation: string;
  password: string;
  telefono: string;
  dni: string;
  direccionEntrega: DireccionEntrega;
}

export interface RegisterClientResponse {
  token: string;
  refreshToken: string;
  clienteId: string;
}

// ─── QR / Link de invitación ───

export interface GenerarQRResponse {
  /** Imagen QR en Base64 (PNG) */
  qrCode: string;
  /** URL pública del link de invitación */
  url: string;
  /** ISO 8601 — el QR expira en 48 horas */
  expiresAt: string;
}

export interface GenerarLinkResponse {
  linkUrl: string;
  token: string;
  /** ISO 8601 — el link expira en 48 horas */
  expiresAt: string;
}

/**
 * Read model for a row of `link-invitacion/vendor/list`. The backend exposes
 * a raw Prisma snake_case row (`expires_at`, `created_at`) with no typed
 * contract yet, so this keeps only the camelCase fields the UI consumes.
 */
export interface LinkInvitacionItem {
  id: string;
  token: string;
  activo: boolean;
  /** ISO 8601 */
  expiresAt: string;
  /** ISO 8601 */
  createdAt: string;
}

// ─── Perfil público para el catálogo del vendedor ───

export interface PerfilPublicoResponse {
  vendedor: {
    nombre: string;
    apellido?: string;
    empresa?: string;
    logo?: string;
    telefono?: string;
    ciudad?: string;
  };
  /** Productos activos, tipado completo desde products.dto */
  catalogo?: ProductResponse[];
}
