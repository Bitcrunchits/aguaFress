import { Routes } from '@angular/router';
import { UserRole } from '@agua/contracts';
import { authGuard, guestGuard, roleGuard } from './core/auth/auth.guard';

export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    redirectTo: 'auth/login',
  },
  {
    path: 'auth/login',
    canActivate: [guestGuard],
    loadComponent: () =>
      import('./features/auth/login-page/login-page').then((module) => module.LoginPage),
  },
  {
    path: 'auth/register-seller',
    canActivate: [guestGuard],
    loadComponent: () =>
      import('./features/auth/register-page/register-page').then(
        (module) => module.RegisterPage,
      ),
  },
  {
    // Deliberately not guest-guarded: a signed-in cliente opening an
    // invitation link must stay on this page to accept the invitation for the
    // inviting vendor (add-provider mode), while anonymous visitors still get
    // the public client registration form.
    path: 'invite/:token',
    loadComponent: () =>
      import('./features/auth/invite-page/invite-page').then((module) => module.InvitePage),
  },
  {
    path: '',
    canActivate: [authGuard],
    loadComponent: () =>
      import('./layout/app-shell/app-shell').then((module) => module.AppShell),
    children: [
      {
        path: 'admin',
        canActivate: [roleGuard(UserRole.SUPER_ADMIN)],
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./features/admin/admin-page/admin-page').then(
                (module) => module.AdminPage,
              ),
          },
          {
            path: 'vendedores',
            loadComponent: () =>
              import('./features/admin/vendedores-list-page/vendedores-list-page').then(
                (module) => module.VendedoresListPage,
              ),
          },
          {
            path: 'productos',
            loadComponent: () =>
              import('./features/admin/admin-productos-page/admin-productos-page').then(
                (module) => module.AdminProductosPage,
              ),
          },
          {
            path: 'panel',
            loadComponent: () =>
              import('./features/admin/admin-dashboard-page/admin-dashboard-page').then(
                (module) => module.AdminDashboardPage,
              ),
          },
          {
            path: 'auditoria',
            loadComponent: () =>
              import('./features/admin/admin-audit-log-page/admin-audit-log-page').then(
                (module) => module.AdminAuditLogPage,
              ),
          },
          {
            path: 'clientes',
            loadComponent: () =>
              import('./features/admin/admin-clientes-page/admin-clientes-page').then(
                (module) => module.AdminClientesPage,
              ),
          },
          {
            path: 'perfil',
            loadComponent: () =>
              import('./features/admin/admin-profile-page/admin-profile-page').then(
                (module) => module.AdminProfilePage,
              ),
          },
        ],
      },
      {
        path: 'vendedor',
        canActivate: [roleGuard(UserRole.VENDEDOR)],
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./features/vendedor/vendedor-page/vendedor-page').then(
                (module) => module.VendedorPage,
              ),
          },
          {
            path: 'catalogo/productos',
            loadComponent: () =>
              import('./features/vendedor/productos-page/productos-page').then(
                (module) => module.VendedorProductosPage,
              ),
          },
          {
            path: 'catalogo/productos/nuevo',
            loadComponent: () =>
              import('./features/vendedor/producto-form-page/producto-form-page').then(
                (module) => module.VendedorProductoFormPage,
              ),
          },
          {
            path: 'catalogo/productos/:id/editar',
            loadComponent: () =>
              import('./features/vendedor/producto-form-page/producto-form-page').then(
                (module) => module.VendedorProductoFormPage,
              ),
          },
          {
            path: 'clientes',
            loadComponent: () =>
              import('./features/vendedor/clientes-page/clientes-page').then(
                (module) => module.VendedorClientesPage,
              ),
          },
          {
            path: 'invitaciones',
            loadComponent: () =>
              import('./features/vendedor/vendedor-invitaciones-page/vendedor-invitaciones-page').then(
                (module) => module.VendedorInvitacionesPage,
              ),
          },
          {
            path: 'pedidos',
            loadComponent: () =>
              import('./features/vendedor/vendedor-pedidos-page/vendedor-pedidos-page').then(
                (module) => module.VendedorPedidosPage,
              ),
          },
          {
            path: 'pedidos/:id',
            loadComponent: () =>
              import(
                './features/vendedor/vendedor-pedido-detalle-page/vendedor-pedido-detalle-page'
              ).then((module) => module.VendedorPedidoDetallePage),
          },
          {
            path: 'perfil',
            loadComponent: () =>
              import('./features/vendedor/vendedor-profile-page/vendedor-profile-page').then(
                (module) => module.VendedorProfilePage,
              ),
          },
        ],
      },
      {
        path: 'cliente',
        canActivate: [roleGuard(UserRole.CLIENTE)],
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./features/cliente/cliente-page/cliente-page').then(
                (module) => module.ClientePage,
              ),
          },
          {
            path: 'catalogo',
            loadComponent: () =>
              import(
                './features/cliente/cliente-catalogo-page/cliente-catalogo-page'
              ).then((module) => module.ClienteCatalogoPage),
          },
          {
            path: 'carrito',
            loadComponent: () =>
              import(
                './features/cliente/cliente-carrito-page/cliente-carrito-page'
              ).then((module) => module.ClienteCarritoPage),
          },
          {
            path: 'pedidos',
            loadComponent: () =>
              import(
                './features/cliente/cliente-pedidos-page/cliente-pedidos-page'
              ).then((module) => module.ClientePedidosPage),
          },
          {
            path: 'pedidos/:id',
            loadComponent: () =>
              import(
                './features/cliente/cliente-pedido-detalle-page/cliente-pedido-detalle-page'
              ).then((module) => module.ClientePedidoDetallePage),
          },
          {
            path: 'perfil',
            loadComponent: () =>
              import(
                './features/cliente/cliente-profile-page/cliente-profile-page'
              ).then((module) => module.ClienteProfilePage),
          },
        ],
      },
    ],
  },
  {
    path: '**',
    redirectTo: 'auth/login',
  },
];
