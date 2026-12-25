import { useState } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AuthProvider, RequireAuth, RequirePendingDeletion } from './auth_context'
import { ErrorBoundary } from './components/error_boundary'
import { ToastProvider } from './components/ui/toast'
import { AppShell } from './components/layout/app_shell'
import { LoginPage } from './pages/login_page'
import { CodeLoginPage } from './pages/code_login_page'
import { RegisterPage } from './pages/register_page'
import { ResetPasswordPage } from './pages/reset_password_page'
import { PendingDeletionPage } from './pages/pending_deletion_page'
import { LegalPage } from './pages/legal_page'
import { ModelsPage } from './features/models/models_page'
import { KnowledgeListPage } from './features/knowledge/knowledge_list_page'
import { KnowledgeDetailPage } from './features/knowledge/knowledge_detail_page'
import { AgentsListPage } from './features/agents/agents_list_page'
import { AgentDetailPage } from './features/agents/agent_detail_page'
import { ResourcesPage } from './features/resources/resources_page'
import { ChatPage } from './features/chat/chat_page'
import { SettingsPage } from './pages/settings_page'
import { AuditPage } from './pages/audit_page'
import { WorkspacePage } from './features/workspace/workspace_page'
import { ProjectDetailPage } from './features/workspace/project_detail_page'
import { NotificationsPage } from './features/notifications/notifications_page'
import { UsagePage } from './features/usage/usage_page'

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
            </ToastProvider>
          </AuthProvider>
        </ErrorBoundary>
      </BrowserRouter>
    </QueryClientProvider>
  )
}
