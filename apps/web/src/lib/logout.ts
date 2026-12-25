import { useState } from 'react'
import { useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../auth_context'
import { useToast } from '../components/ui/toast'
import { errorMessage } from './errors'

/**
 * Shared logout flow: clear local caches and navigate only after the server confirms
 * logout (204) or reports the session is already gone (401). Failures keep the user
 * signed in and surface an error toast so the user can retry.
 */
export function useLogoutFlow() {
  const { logout } = useAuth()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { toast } = useToast()
  const [loggingOut, setLoggingOut] = useState(false)

  const handleLogout = async (): Promise<boolean> => {
    if (loggingOut) return false
    setLoggingOut(true)
    try {
      await logout({
        beforeClear: () => {
          queryClient.clear()
          navigate('/login', { replace: true })
        },
      })
      // One-off result: a short toast confirms the action without leaving a persistent
      // green banner on the login page.
      toast('已退出登录', 'success')
      return true
    } catch (err) {
      toast(`退出登录失败：${errorMessage(err, '请检查网络后重试')}`, 'error')
      return false
    } finally {
      setLoggingOut(false)
    }
  }

  return { loggingOut, handleLogout }
}
