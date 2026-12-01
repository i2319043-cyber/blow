import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';
import { ManagerApp } from './components/ManagerApp';
import { installClientErrorReporting } from './utils/telemetry';
import { warnMissingApiBase } from './utils/apiBase';
import { isNative } from './utils/native';

// Телеметрия ошибок ставится до первого рендера, чтобы поймать и ошибки
// инициализации (например, недоступный localStorage в приватном режиме).
installClientErrorReporting();

// Сборка для APK без адреса API — самая частая причина «пустого экрана»
// в установленном приложении: предупреждаем сразу, а не после жалобы.
warnMissingApiBase(import.meta.env?.VITE_API_BASE, isNative());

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

/**
 * Передача экрана от мгновенной заставки (index.html) к приложению (v3.28).
 *
 * Класс `booting` прятал #root, пока React не смонтировался; снимаем его в
 * следующем кадре, чтобы браузер успел отрисовать первый экран под заставкой —
 * иначе получился бы короткий белый миг уже после неё.
 */
requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    document.documentElement.classList.remove('booting');
    // Если заставка почему-то не смонтировалась (ошибка в приложении),
    // статическая всё равно уйдёт и не закроет интерфейс навсегда.
    window.setTimeout(() => {
      document.getElementById('boot-splash')?.remove();
    }, 1200);
  });
});
