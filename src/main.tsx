import { createRoot } from 'react-dom/client'
import App from './App'
import AccessGate from './AccessGate'
import { getPathRole } from './api'
import { initTheme } from './theme'
import './styles.css'
import './graphite.css'
import './login.css'

initTheme()

const route = getPathRole(window.location.pathname)
const publicShare = route.kind === 'publicShare' || route.kind === 'legacyShare'

createRoot(document.getElementById('root')!).render(
  publicShare ? <App /> : <AccessGate><App /></AccessGate>
)
