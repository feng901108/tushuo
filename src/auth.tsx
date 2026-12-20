import { createContext, useContext } from 'react'
import type { AuthAccount } from './types'

export interface AuthContextValue {
  /** false = 本地开发模式（没有账号系统，保持旧的令牌式访问） */
  authEnabled: boolean
  account: AuthAccount | null
  feishuEnabled: boolean
}

export const AuthContext = createContext<AuthContextValue>({
  authEnabled: false,
  account: null,
  feishuEnabled: false
})

export function useAuth(): AuthContextValue {
  return useContext(AuthContext)
}
