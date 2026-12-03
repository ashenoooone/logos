import '@mantine/core/styles.css'
import './styles/global.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './app'

const rootElement = document.getElementById('root')

if (!rootElement) {
  throw new Error('Не найден элемент #root')
}

// VITE_MOCK=1 — демо-сборка без бэкенда (GitHub Pages), API в localStorage.
const ready =
  import.meta.env.VITE_MOCK === '1'
    ? import('./mock-backend').then((mock) => mock.installMockBackend())
    : Promise.resolve()

void ready.then(() =>
  createRoot(rootElement).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
)
