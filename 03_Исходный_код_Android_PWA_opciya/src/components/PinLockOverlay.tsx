import React, { useEffect, useRef, useState } from 'react';
import { Lock, Delete, ShieldCheck, ShieldAlert, AlertTriangle } from 'lucide-react';
import {
  PIN_LOCKOUT_MS,
  PIN_MAX_ATTEMPTS,
  hashPin,
  readAttemptState,
  resetAttemptState,
  writeAttemptState,
} from '../utils/pin';

interface PinLockOverlayProps {
  mode: 'unlock' | 'setup';
  /** Хэш установленного PIN (только для mode="unlock") */
  expectedHash?: string | null;
  /** Вызывается после успешной проверки (mode="unlock") */
  onUnlocked?: () => void;
  /** Вызывается после двухшаговой установки: передаётся готовый хэш (mode="setup") */
  onPinSet?: (hash: string) => void;
  onCancel?: () => void;
  /** Сброс локального PIN (внутри — отдельное подтверждение) */
  onResetPin?: () => void;
}

export const PinLockOverlay: React.FC<PinLockOverlayProps> = ({
  mode,
  expectedHash,
  onUnlocked,
  onPinSet,
  onCancel,
  onResetPin,
}) => {
  const [digits, setDigits] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  // setup: сначала ввод, затем повтор для подтверждения
  const [step, setStep] = useState<'enter' | 'confirm'>('enter');
  const [firstPin, setFirstPin] = useState<string>('');
  const [resetConfirm, setResetConfirm] = useState<boolean>(false);
  const [lockedUntil, setLockedUntil] = useState<number>(() => readAttemptState().lockedUntil);
  const [tick, setTick] = useState<number>(0);
  const busyRef = useRef<boolean>(false);

  // Обратный отсчёт блокировки после серии неверных попыток
  useEffect(() => {
    if (lockedUntil <= Date.now()) return;
    const t = window.setInterval(() => setTick((v) => v + 1), 500);
    return () => window.clearInterval(t);
  }, [lockedUntil]);

  const lockRemainingSec = Math.max(0, Math.ceil((lockedUntil - Date.now()) / 1000));
  const isLockedOut = lockRemainingSec > 0;

  useEffect(() => {
    if (!isLockedOut && lockedUntil !== 0) {
      setLockedUntil(0);
      writeAttemptState({ fails: 0, lockedUntil: 0 });
    }
  }, [isLockedOut, lockedUntil, tick]);

  const registerFailure = (message: string) => {
    const prev = readAttemptState();
    const fails = prev.fails + 1;
    if (fails >= PIN_MAX_ATTEMPTS) {
      const until = Date.now() + PIN_LOCKOUT_MS;
      writeAttemptState({ fails: 0, lockedUntil: until });
      setLockedUntil(until);
      setError(`Слишком много попыток. Подождите ${Math.ceil(PIN_LOCKOUT_MS / 1000)} с.`);
    } else {
      writeAttemptState({ fails, lockedUntil: 0 });
      setError(`${message} Осталось попыток: ${PIN_MAX_ATTEMPTS - fails}.`);
    }
    setTimeout(() => setDigits(''), 320);
  };

  const submitDigits = async (value: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      if (mode === 'setup') {
        if (step === 'enter') {
          setFirstPin(value);
          setStep('confirm');
          setDigits('');
          setError('');
          return;
        }
        if (value !== firstPin) {
          setError('PIN-коды не совпали. Начните заново.');
          setFirstPin('');
          setStep('enter');
          setTimeout(() => setDigits(''), 320);
          return;
        }
        const hash = await hashPin(value);
        onPinSet?.(hash);
        return;
      }

      const hash = await hashPin(value);
      if (expectedHash && hash === expectedHash) {
        resetAttemptState();
        onUnlocked?.();
      } else {
        registerFailure('Неверный PIN-код.');
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handlePress = (d: string) => {
    if (isLockedOut || busy) return;
    setError('');
    if (digits.length >= 4) return;
    const next = digits + d;
    setDigits(next);
    if (next.length === 4) {
      window.setTimeout(() => void submitDigits(next), 120);
    }
  };

  const handleBackspace = () => {
    setError('');
    setDigits((prev) => prev.slice(0, -1));
  };

  const title =
    mode === 'setup'
      ? step === 'enter'
        ? 'Задайте 4-значный PIN'
        : 'Повторите PIN-код'
      : 'Опция заблокирована';

  const subtitle =
    mode === 'setup'
      ? step === 'enter'
        ? 'Быстрая локальная защита экрана на устройстве Android'
        : 'Введите тот же код ещё раз для подтверждения'
      : 'Введите ваш 4-значный PIN-код для доступа';

  return (
    <div className="absolute inset-0 z-50 bg-[#0B1120]/98 backdrop-blur-md flex flex-col items-center justify-center p-6">
      <div className="w-full max-w-[290px] flex flex-col items-center space-y-5">
        <div className="w-12 h-12 rounded-2xl bg-blue-600/20 border border-blue-500/40 flex items-center justify-center">
          {isLockedOut ? (
            <ShieldAlert className="w-6 h-6 text-rose-400" />
          ) : mode === 'setup' ? (
            <ShieldCheck className="w-6 h-6 text-blue-400" />
          ) : (
            <Lock className="w-6 h-6 text-blue-400" />
          )}
        </div>

        <div className="text-center space-y-1">
          <h3 className="text-base font-extrabold text-white">{title}</h3>
          <p className="text-[11.5px] text-slate-400">{subtitle}</p>
        </div>

        {/* 4 PIN dots */}
        <div className="flex items-center gap-3.5 py-1">
          {[0, 1, 2, 3].map((i) => (
            <span
              key={i}
              className={`w-3.5 h-3.5 rounded-full border transition ${
                i < digits.length
                  ? 'bg-blue-500 border-blue-400 scale-110'
                  : 'bg-slate-800 border-slate-600'
              }`}
            />
          ))}
        </div>

        {isLockedOut ? (
          <div className="text-[11.5px] font-semibold text-rose-300 text-center">
            Ввод заблокирован на {lockRemainingSec} с
          </div>
        ) : (
          error && <div className="text-[11px] font-semibold text-rose-400 text-center">{error}</div>
        )}

        {/* Numeric Android Keypad */}
        <div className="grid grid-cols-3 gap-2.5 w-full">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => handlePress(n)}
              disabled={isLockedOut || busy}
              className="h-13 rounded-2xl bg-[#131C31] hover:bg-[#1B2640] active:scale-95 border border-slate-800 text-lg font-bold text-white transition cursor-pointer tabular-nums disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {n}
            </button>
          ))}
          <button
            type="button"
            onClick={onCancel}
            disabled={!onCancel || busy}
            className="h-13 rounded-2xl text-xs font-bold text-slate-400 hover:text-white disabled:opacity-0 cursor-pointer"
          >
            Отмена
          </button>
          <button
            type="button"
            onClick={() => handlePress('0')}
            disabled={isLockedOut || busy}
            className="h-13 rounded-2xl bg-[#131C31] hover:bg-[#1B2640] active:scale-95 border border-slate-800 text-lg font-bold text-white transition cursor-pointer tabular-nums disabled:opacity-40 disabled:cursor-not-allowed"
          >
            0
          </button>
          <button
            type="button"
            onClick={handleBackspace}
            disabled={isLockedOut || busy}
            className="h-13 rounded-2xl bg-[#131C31] hover:bg-[#1B2640] active:scale-95 border border-slate-800 flex items-center justify-center text-slate-300 cursor-pointer disabled:opacity-40"
            title="Удалить"
          >
            <Delete className="w-5 h-5" />
          </button>
        </div>

        {mode === 'unlock' && onResetPin && !resetConfirm && (
          <button
            type="button"
            onClick={() => setResetConfirm(true)}
            className="text-[11px] font-semibold text-slate-400 hover:text-amber-300 underline cursor-pointer"
          >
            Забыли PIN-код?
          </button>
        )}

        {mode === 'unlock' && onResetPin && resetConfirm && (
          <div className="w-full rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <p className="text-[11px] text-amber-200 leading-snug">
                Сброс снимет только локальную блокировку экрана. Баланс, история и чат останутся на
                сервере.
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setResetConfirm(false);
                  onResetPin();
                }}
                className="flex-1 py-1.5 rounded-lg bg-amber-500 text-slate-900 text-[11px] font-bold cursor-pointer"
              >
                Сбросить PIN
              </button>
              <button
                type="button"
                onClick={() => setResetConfirm(false)}
                className="flex-1 py-1.5 rounded-lg bg-slate-800 text-slate-200 text-[11px] font-bold border border-slate-700 cursor-pointer"
              >
                Отмена
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
