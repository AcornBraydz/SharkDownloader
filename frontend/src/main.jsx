import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// Fuente servida localmente (sin peticiones a Google Fonts)
import '@fontsource/outfit/300.css'
import '@fontsource/outfit/400.css'
import '@fontsource/outfit/600.css'
import '@fontsource/outfit/800.css'
import './index.css'
import App from './App.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
