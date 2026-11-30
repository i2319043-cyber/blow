import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';
import { installClientErrorReporting } from './utils/telemetry';

// Телеметрия ошибок ставится до первого рендера, чтобы поймать и ошибки
// инициализации (например, недоступный localStorage в приватном режиме).
installClientErrorReporting();

// Регистрацией service worker занимается useServiceWorkerUpdate (внутри App):
// он же показывает баннер «Доступна новая версия» и управляет активацией.

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
