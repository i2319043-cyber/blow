import React from 'react';
import type { BrandVariant } from './Logo';

/**
 * Фон приложения (v3.28).
 *
 * Раньше фон был плоским `#060B16`. Плоскость читается как «сделано на скорую
 * руку», но картинка-обои — это лишние сотни килобайт и проблемы с контрастом
 * текста. Поэтому здесь три вещи, все на CSS:
 *
 *  • два больших мягких пятна цвета (синее сверху, изумрудное справа снизу;
 *    у руководителя — индиго и золото), медленно дрейфуют за 26 с;
 *  • сетка 1 px с маской, чтобы работала как «ткань» интерфейса, а не как клетка;
 *  • тонкая шумовая текстура (inline SVG, ~0.4 КБ), которая убирает полосы
 *    градиента на дешёвых матрицах телефонов.
 *
 * Слой `pointer-events-none` и `fixed`: не участвует в прокрутке и не ловит тапы.
 */
export const Backdrop: React.FC<{ variant?: BrandVariant; subtle?: boolean }> = ({
  variant = 'client',
  subtle = false,
}) => {
  const isManager = variant === 'manager';
  return (
    <div
      className={`brand-backdrop ${isManager ? 'brand-backdrop-manager' : ''} ${subtle ? 'brand-backdrop-subtle' : ''}`}
      aria-hidden="true"
    >
      <div className="brand-glow brand-glow-a" />
      <div className="brand-glow brand-glow-b" />
      <div className="brand-grid" />
      <div className="brand-noise" />
    </div>
  );
};
