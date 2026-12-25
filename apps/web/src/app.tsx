import { useState } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AuthProvider, RequireAuth, RequirePendingDeletion } from './auth_context'
import { ErrorBoundary } from './components/error_boundary'
import { ToastProvider } from './components/ui/toast'
import { AppShell } from './components/layout/app_shell'
import { RouteFallback, Suspense, lazyRoute } from './lib/lazy_route'
// Kept out of code splitting: the login screen is the first paint for every signed-out
// visitor, and it must not wait on a second network round trip.
import { LoginPage } from './pages/login_page'

const ChatPage = lazyRoute(() => import('./features/chat/chat_page'), 'ChatPage')

const CodeLoginPage = lazyRoute(() => import('./pages/code_login_page'), 'CodeLoginPage')
const RegisterPage = lazyRoute(() => import('./pages/register_page'), 'RegisterPage')
const ResetPasswordPage = lazyRoute(
  () => import('./pages/reset_password_page'),
  'ResetPasswordPage',
)
const PendingDeletionPage = lazyRoute(
  () => import('./pages/pending_deletion_page'),
  'PendingDeletionPage',
)
const LegalPage = lazyRoute(() => import('./pages/legal_page'), 'LegalPage')
const ModelsPage = lazyRoute(() => import('./features/models/models_page'), 'ModelsPage')
const KnowledgeListPage = lazyRoute(
  () => import('./features/knowledge/knowledge_list_page'),
  'KnowledgeListPage',
)
const KnowledgeDetailPage = lazyRoute(
  () => import('./features/knowledge/knowledge_detail_page'),
  'KnowledgeDetailPage',
)
const AgentsListPage = lazyRoute(
  () => import('./features/agents/agents_list_page'),
  'AgentsListPage',
)
const AgentDetailPage = lazyRoute(
  () => import('./features/agents/agent_detail_page'),
  'AgentDetailPage',
)
const ResourcesPage = lazyRoute(
  () => import('./features/resources/resources_page'),
  'ResourcesPage',
)
const SettingsPage = lazyRoute(() => import('./pages/settings_page'), 'SettingsPage')
const AuditPage = lazyRoute(() => import('./pages/audit_page'), 'AuditPage')
const WorkspacePage = lazyRoute(
  () => import('./features/workspace/workspace_page'),
  'WorkspacePage',
)
const ProjectDetailPage = lazyRoute(
  () => import('./features/workspace/project_detail_page'),
  'ProjectDetailPage',
)
const NotificationsPage = lazyRoute(
  () => import('./features/notifications/notifications_page'),
  'NotificationsPage',
)
const UsagePage = lazyRoute(() => import('./features/usage/usage_page'), 'UsagePage')

export function App() {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            refetchOnWindowFocus: false,
            retry: false,
            staleTime: 10_000,
          },
          mutations: {
            retry: false,
          },
        },
      }),
  )

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ErrorBoundary>
          <AuthProvider>
            <ToastProvider>
              <Suspense fallback={<RouteFallback />}>
                <Routes>
                  <Route path="/login" element={<LoginPage />} />
                  <Route path="/login/code" element={<CodeLoginPage />} />
                  <Route path="/register" element={<RegisterPage />} />
                  <Route path="/reset-password" element={<ResetPasswordPage />} />
                  <Route path="/legal/:document" element={<LegalPage />} />
                  <Route
                    path="/account/pending-deletion"
                    element={
                      <RequirePendingDeletion>
                        <PendingDeletionPage />
                      </RequirePendingDeletion>
                    }
                  />
                  <Route
                    element={
                      <RequireAuth>
                        <AppShell />
                      </RequireAuth>
                    }
                  >
                    <Route index element={<Navigate to="/chat" replace />} />
                    <Route path="/chat" element={<ChatPage />} />
                    <Route path="/chat/:conversationId" element={<ChatPage />} />
                    <Route path="/workspace" element={<WorkspacePage />} />
                    <Route path="/workspace/projects/:projectId" element={<ProjectDetailPage />} />
                    <Route path="/agents" element={<AgentsListPage />} />
                    <Route path="/agents/:id" element={<AgentDetailPage />} />
                    <Route path="/knowledge" element={<KnowledgeListPage />} />
                    <Route path="/knowledge/:id" element={<KnowledgeDetailPage />} />
                    <Route path="/resources" element={<ResourcesPage />} />
                    <Route path="/models" element={<ModelsPage />} />
                    <Route path="/usage" element={<UsagePage />} />
                    <Route path="/notifications" element={<NotificationsPage />} />
                    <Route path="/settings" element={<SettingsPage />} />
                    <Route path="/settings/audit" element={<AuditPage />} />
                  </Route>
                  <Route path="*" element={<Navigate to="/chat" replace />} />
                </Routes>
              </Suspense>
            </ToastProvider>
          </AuthProvider>
        </ErrorBoundary>
      </BrowserRouter>
    </QueryClientProvider>
  )
}
