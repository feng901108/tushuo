import { createRoot } from 'react-dom/client'
import App from './App'
import AccessGate from './AccessGate'
import { getPathRole } from './api'
import './styles.css'

const route = getPathRole(window.location.pathname)
const publicShare = route.kind === 'publicShare' || route.kind === 'legacyShare'

createRoot(document.getElementById('root')!).render(
  publicShare ? <App /> : <AccessGate><App /></AccessGate>
)
