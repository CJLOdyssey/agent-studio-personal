// 全部 auth_context 模块替身（单例）。
//
// 与 endpoints_double 同理：多个测试文件各自内联 mock auth_context 时，关闭隔离运行会
// 出现“组件读旧状态对象、测试改新对象”的错配。全仓统一从这里取同一个可变状态对象，
// 各测试在 beforeEach 里改 `authDouble.status` / `authDouble.user` 表达登录态。
import { vi, type Mock } from 'vitest'
import { testUser } from './test_fixtures'

interface AuthDouble {
  status: 'loading' | 'authenticated' | 'anonymous'
  user: Record<string, unknown> | null
  completeLogin: Mock
  clearSession: Mock
  logout: Mock
}

export const authDouble: AuthDouble = {
  status: 'authenticated',
  user: testUser as unknown as Record<string, unknown>,
  completeLogin: vi.fn(),
  clearSession: vi.fn(),
  logout: vi.fn(),
}

export const useAuth = () => authDouble

/** 恢复未登录之外的默认态：已认证 + testUser + 无调用记录。各测试在 beforeEach 里先复位再改。 */
export const resetAuthDouble = () => {
  authDouble.status = 'authenticated'
  authDouble.user = testUser as unknown as Record<string, unknown>
  authDouble.completeLogin.mockReset()
  authDouble.clearSession.mockReset()
  authDouble.logout.mockReset().mockResolvedValue(undefined)
}
