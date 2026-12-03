import {
  createRootRoute,
  createRoute,
  createRouter,
  type RouterHistory,
} from '@tanstack/react-router'

import { AdminLoginPage } from '@/pages/admin-login/admin-login-page'
import { AuditLogPage } from '@/pages/audit-log/audit-log-page'
import { ChannelsPage } from '@/pages/channels/channels-page'
import { EmployeesPage } from '@/pages/employees/employees-page'
import { EmailConfirmationPage } from '@/pages/email-confirmation/email-confirmation-page'
import { InboxPage } from '@/pages/inbox/inbox-page'
import { InvitationPage } from '@/pages/invitation/invitation-page'
import { LoginPage } from '@/pages/login/login-page'
import { ProfilePage } from '@/pages/profile/profile-page'
import { ReportsPage } from '@/pages/reports/reports-page'
import { HomePage } from '@/pages/home/home-page'
import { NotFoundPage } from '@/pages/not-found/not-found-page'
import { TagCatalogPage } from '@/pages/tag-catalog/tag-catalog-page'
import { AdministratorLayout } from './layouts/administrator-layout'
import { AnonymousLayout } from './layouts/anonymous-layout'
import { AuthenticatedLayout } from './layouts/authenticated-layout'
import { ManagerLayout } from './layouts/manager-layout'
import { RootLayout } from './layouts/root-layout'
 

// SPA-пути не должны начинаться с API-префиксов из vite.config.ts
// (/health, /auth, /admin, /invitations, /account, /conversations, /messages, /tags).

const rootRoute = createRootRoute({
  component: RootLayout,
  notFoundComponent: NotFoundPage,
})

const anonymousRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'anonymous',
  component: AnonymousLayout,
})

const authenticatedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'authenticated',
  component: AuthenticatedLayout,
})

const administratorRoute = createRoute({
  getParentRoute: () => authenticatedRoute,
  id: 'administrator',
  component: AdministratorLayout,
})

const managerRoute = createRoute({
  getParentRoute: () => authenticatedRoute,
  id: 'manager',
  component: ManagerLayout,
})

const routeTree = rootRoute.addChildren([
  anonymousRoute.addChildren([
    createRoute({ getParentRoute: () => anonymousRoute, path: '/login', component: LoginPage }),
    createRoute({
      getParentRoute: () => anonymousRoute,
      path: '/login/admin',
      component: AdminLoginPage,
    }),
  ]),
  authenticatedRoute.addChildren([
    createRoute({ getParentRoute: () => authenticatedRoute, path: '/', component: HomePage }),
    administratorRoute.addChildren([
      createRoute({
        getParentRoute: () => administratorRoute,
        path: '/employees',
        component: EmployeesPage,
      }),
      createRoute({
        getParentRoute: () => administratorRoute,
        path: '/channels',
        component: ChannelsPage,
      }),
      createRoute({
        getParentRoute: () => administratorRoute,
        path: '/tag-catalog',
        component: TagCatalogPage,
      }),
      createRoute({
        getParentRoute: () => administratorRoute,
        path: '/reports',
        component: ReportsPage,
      }),
      createRoute({
        getParentRoute: () => administratorRoute,
        path: '/audit-log',
        component: AuditLogPage,
      }),
    ]),
    managerRoute.addChildren([
      createRoute({ getParentRoute: () => managerRoute, path: '/inbox', component: InboxPage }),
      createRoute({ getParentRoute: () => managerRoute, path: '/profile', component: ProfilePage }),
    ]),
  ]),
  // Ссылки из писем открываются в любом состоянии сессии: успех создаёт новую сессию.
  createRoute({ getParentRoute: () => rootRoute, path: '/invitation', component: InvitationPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/email-confirmation',
    component: EmailConfirmationPage,
  }),
])

export function createAppRouter(history?: RouterHistory) {
  return createRouter({ routeTree, history, basepath: import.meta.env.BASE_URL })
}

export const router = createAppRouter()

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
