// 多个测试文件都对 `../../api/endpoints` 注册 mock 时，模块替身必须共用同一批 vi.fn 实例：
// 关隔离运行时同一模块图被复用，重复注册会产生“设置写在新实例、组件读旧实例”的错配，
// 表现为后执行文件的断言全部失效。这里提供单例替身，由各测试文件的异步 factory 引入。
import { vi, type Mock } from 'vitest'

// 显式标注为可命名的 Mock 类型：辅助函数的推断类型引用了 vitest 内部 Procedure，不可移植。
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
