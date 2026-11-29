import React, { useState } from 'react';
import { Lock, Delete, ShieldCheck } from 'lucide-react';

interface PinLockOverlayProps {
  mode: 'unlock' | 'setup';
  expectedPin: string | null;
  onSuccess: (pin: string) => void;
  onCancel?: () => void;
  onResetPin?: () => void;
}

export const PinLockOverlay: React.FC<PinLockOverlayProps> = ({
  mode,
  expectedPin,
  onSuccess,
  onCancel,
  onResetPin,
}) => {
  const [digits, setDigits] = useState<string>('');
  const [error, setError] = useState<string>('');

  const handlePress = (d: string) => {
    setError('');
    if (digits.length >= 4) return;
    const next = digits + d;
    setDigits(next);

    if (next.length === 4) {
      if (mode === 'setup') {
        setTimeout(() => onSuccess(next), 120);
      } else if (next === expectedPin) {
        setTimeout(() => onSuccess(next), 120);
      } else {
        setError('Неверный PIN-код. Попробуйте ещё раз.');
        setTimeout(() => setDigits(''), 320);
      }
    }
  };

  const handleBackspace = () => {
    setError('');
    setDigits((prev) => prev.slice(0, -1));
  };

  return (
    <div className="absolute inset-0 z-50 bg-[#0B1120]/98 backdrop-blur-md flex flex-col items-center justify-center p-6">
      <div className="w-full max-w-[290px] flex flex-col items-center space-y-5">
        <div className="w-12 h-12 rounded-2xl bg-blue-600/20 border border-blue-500/40 flex items-center justify-center">
          {mode === 'setup' ? (
            <ShieldCheck className="w-6 h-6 text-blue-400" />
          ) : (
            <Lock className="w-6 h-6 text-blue-400" />
          )}
        </div>

        <div className="text-center space-y-1">
          <h3 className="text-base font-extrabold text-white">
            {mode === 'setup' ? 'Задайте 4-значный PIN' : 'Опция заблокирована'}
          </h3>
          <p className="text-[11.5px] text-slate-400">
            {mode === 'setup'
              ? 'Быстрая локальная защита экрана на устройстве Android'
              : 'Введите ваш 4-значный PIN-код для доступа'}
          </p>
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

        {error && <div className="text-[11px] font-semibold text-rose-400 text-center">{error}</div>}

        {/* Numeric Android Keypad */}
        <div className="grid grid-cols-3 gap-2.5 w-full">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => handlePress(n)}
              className="h-13 rounded-2xl bg-[#131C31] hover:bg-[#1B2640] active:scale-95 border border-slate-800 text-lg font-bold text-white transition cursor-pointer tabular-nums"
            >
              {n}
            </button>
          ))}
          <button
            type="button"
            onClick={onCancel}
            disabled={!onCancel}
            className="h-13 rounded-2xl text-xs font-bold text-slate-400 hover:text-white disabled:opacity-0 cursor-pointer"
          >
            Отмена
          </button>
          <button
            type="button"
            onClick={() => handlePress('0')}
            className="h-13 rounded-2xl bg-[#131C31] hover:bg-[#1B2640] active:scale-95 border border-slate-800 text-lg font-bold text-white transition cursor-pointer tabular-nums"
          >
            0
          </button>
          <button
            type="button"
            onClick={handleBackspace}
            className="h-13 rounded-2xl bg-[#131C31] hover:bg-[#1B2640] active:scale-95 border border-slate-800 flex items-center justify-center text-slate-300 cursor-pointer"
            title="Удалить"
          >
            <Delete className="w-5 h-5" />
          </button>
        </div>

        {mode === 'unlock' && onResetPin && (
          <button
            type="button"
            onClick={onResetPin}
            className="text-[11px] font-semibold text-slate-400 hover:text-amber-300 underline cursor-pointer"
          >
            Сбросить локальный PIN-код
          </button>
        )}
      </div>
    </div>
  );
};
