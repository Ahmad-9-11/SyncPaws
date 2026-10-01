/**
 * Settings renderer entry. Mounts the React tree and pulls in the shared theme
 * stylesheet (Tailwind layers + the semantic CSS variables the whole UI reads).
 */
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import '../shared/theme.css'

const container = document.getElementById('root')
if (!container) throw new Error('settings: #root element is missing')

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>
)
