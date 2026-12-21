import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app'
import { consumeAccessTokenKey } from './auth_store'
import { initTheme } from './lib/theme'
import './styles/tokens.css'
import './styles/base.css'
import './styles/auth.css'

consumeAccessTokenKey()
initTheme()

const root = document.getElementById('root')
if (!root) throw new Error('missing #root element')
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
