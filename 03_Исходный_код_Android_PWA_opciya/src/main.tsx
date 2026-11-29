import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';

// Регистрацией service worker занимается useServiceWorkerUpdate (внутри App):
// он же показывает баннер «Доступна новая версия» и управляет активацией.

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
