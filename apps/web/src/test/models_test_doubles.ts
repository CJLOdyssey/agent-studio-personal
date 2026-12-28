// models 相关测试文件共用的模块替身。
// 多个测试文件都对同一模块注册 `vi.mock` 时，替身必须是同一批 vi.fn 实例：关闭隔离运行时
// 同一模块图被复用，重复注册会产生“设置写在新实例、组件读旧实例”的错配。由各文件的
// 异步 factory 通过 `await import(...)` 引入，保证只实例化一次。
import { vi, type Mock } from 'vitest'
import { testUser } from './test_fixtures'

// 显式标注为可命名的 Mock 类型：推断类型会引用 vitest 内部的 Procedure，不可移植。
export const modelsApiMock: Record<string, Mock> = {
  listProviders: vi.fn(),
  createProvider: vi.fn(),
  updateProvider: vi.fn(),
  deleteProvider: vi.fn(),
  updateCredential: vi.fn(),
  verifyProvider: vi.fn(),
  remoteModels: vi.fn(),
  listModels: vi.fn(),
  createModel: vi.fn(),
  updateModel: vi.fn(),
  deleteModel: vi.fn(),
  testModel: vi.fn(),
}

export const settingsApiMock: Record<string, Mock> = {
  get: vi.fn(),
  patch: vi.fn(),
  reset: vi.fn(),
  usageSummary: vi.fn(),
  unreadCount: vi.fn(),
}

// 显式标注返回结构：不标会推断出引用 vitest 内部 Procedure 的不可移植类型（TS2883）。
export const authContextMock: {
  useAuth: () => {
    status: 'authenticated'
    user: Record<string, unknown>
    completeLogin: Mock
    logout: Mock
  }
} = {
  useAuth: () => ({
    status: 'authenticated',
    user: testUser,
    completeLogin: vi.fn(),
    logout: vi.fn().mockResolvedValue(undefined),
  }),
}
