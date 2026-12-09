import { createI18n, detectLanguage } from '@braskit/i18n'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { bootstrap } from './bootstrap.ts'
import './styles/app.css'

const root = document.getElementById('root')
if (!root) throw new Error('Missing application root')
const bridge = window.braskit

bootstrap({ window, ...(bridge ? { bridge } : {}) }).then(
  (started) => {
    createRoot(root).render(<App {...started} bridge={bridge} />)
  },
  (error: unknown) => {
    console.error('Braskit could not start', error)
    const message = createI18n(detectLanguage(navigator.languages)).t('shell.startupFailed')
    const alert = document.createElement('p')
    alert.setAttribute('role', 'alert')
    alert.textContent = message
    root.replaceChildren(alert)
  },
)
