import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';
import { ManagerApp } from './components/ManagerApp';
import { installClientErrorReporting } from './utils/telemetry';

// Телеметрия ошибок ставится до первого рендера, чтобы поймать и ошибки
// инициализации (например, недоступный localStorage в приватном режиме).
installClientErrorReporting();

// Регистрацией service worker занимается useServiceWorkerUpdate (внутри App):
// он же показывает баннер «Доступна новая версия» и управляет активацией.

/**
 * Приложение №2 (руководитель) живёт в той же сборке и открывается по `/manager`
 * или `/?app=manager`. Отдельный бандл не нужен: экран один, а общий API-клиент
 * уже умеет продлевать сессию руководителя.
 */
const isManagerApp =
  window.location.pathname.replace(/\/+$/, '') === '/manager' ||
  new URLSearchParams(window.location.search).get('app') === 'manager';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isManagerApp ? <ManagerApp /> : <App />}
  </StrictMode>,
);
