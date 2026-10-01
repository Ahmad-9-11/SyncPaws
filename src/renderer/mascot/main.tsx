/**
 * Mascot renderer entry. Mounts the cat and pulls in the shared theme variables
 * (for the accent-tinted armed glow) plus the mascot-only stylesheet (layering,
 * sway/pounce keyframes). The window itself is transparent and click-through —
 * see `windows/mascot.ts`.
 */
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Mascot } from './Mascot'
import '../shared/theme.css'
import './mascot.css'

const container = document.getElementById('root')
if (!container) throw new Error('mascot: #root element is missing')

createRoot(container).render(
  <StrictMode>
    <Mascot />
  </StrictMode>
)
