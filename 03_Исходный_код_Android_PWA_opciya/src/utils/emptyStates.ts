/**
 * Тексты пустых состояний (v3.31).
 *
 * Логика вынесена из компонентов в чистые функции: текст пустого экрана — это
 * тоже правило, и оно должно быть проверяемым. Главное различие, которое раньше
 * терялось: «данных нет совсем» и «фильтры ничего не оставили» — это разные
 * ситуации, и выходить из них нужно по-разному.
 */

export interface EmptyCopy {
  title: string;
  description: string;
  hint?: string;
}

const DIR_LABEL: Record<string, string> = {
  HIGHER: '«Выше»',
  LOWER: '«Ниже»',
  CORRIDOR: '«Коридор»',
};

const STATUS_LABEL: Record<string, string> = {
  PENDING: 'в игре',
  WON: 'выигранные',
  LOST: 'проигранные',
  VOID: 'возвраты',
};

/** Склейка списка фильтров в читаемую фразу: «пара EURUSD и тип «Выше»». */
function describeFilters(parts: string[]): string | undefined {
  const active = parts.filter(Boolean);
  if (active.length === 0) return undefined;
  if (active.length === 1) return active[0];
  return `${active.slice(0, -1).join(', ')} и ${active[active.length - 1]}`;
}

export interface SignalsEmptyInput {
  /** Сколько сигналов пришло с сервера (без учёта фильтров). */
  total: number;
  symbolFilter: string;
  dirFilter: string;
}

export function signalsEmptyCopy({ total, symbolFilter, dirFilter }: SignalsEmptyInput): EmptyCopy {
  const filters = describeFilters([
    symbolFilter !== 'ALL' ? `пара ${symbolFilter}` : '',
    dirFilter !== 'ALL' ? `тип ${DIR_LABEL[dirFilter] ?? dirFilter}` : '',
  ]);

  if (total === 0) {
    return {
      title: 'Сигналов пока нет',
      description:
        'Движок проверяет каждую закрытую свечу. Первые сигналы обычно появляются в течение нескольких минут после открытия рынка.',
      hint: 'Часы FX работают с воскресенья 22:00 до пятницы 22:00 UTC — в выходные новых сигналов не будет.',
    };
  }
  return {
    title: 'По вашим фильтрам совпадений нет',
    description: `Сейчас есть ${total} ${plural(total, 'сигнал', 'сигнала', 'сигналов')}, но ни один не подходит: ${filters ?? 'фильтры слишком узкие'}.`,
    hint: 'Снимите один из фильтров — список обновится сразу.',
  };
}

export interface HistoryEmptyInput {
  total: number;
  symbolFilter: string;
  statusFilter: string;
  dirFilter: string;
}

export function historyEmptyCopy({
  total,
  symbolFilter,
  statusFilter,
  dirFilter,
}: HistoryEmptyInput): EmptyCopy {
  if (total === 0) {
    return {
      title: 'Здесь появится ваша история',
      description:
        'Каждый прогноз сохраняется вместе с расчётом: цена входа, цель, исход и запись в журнале баллов. Ничего не удаляется — даже проигранные.',
      hint: 'Сделайте первый прогноз на вкладке «График», например на 30 секунд.',
    };
  }

  const filters = describeFilters([
    symbolFilter !== 'ALL' ? `пара ${symbolFilter}` : '',
    statusFilter !== 'ALL' ? STATUS_LABEL[statusFilter] ?? statusFilter : '',
    dirFilter !== 'ALL' ? `тип ${DIR_LABEL[dirFilter] ?? dirFilter}` : '',
  ]);

  return {
    title: 'Под фильтры ничего не попало',
    description: `В истории ${total} ${plural(total, 'прогноз', 'прогноза', 'прогнозов')}, но выбранные условия отсекают их все${filters ? `: ${filters}` : ''}.`,
    hint: 'Верните фильтры в «Все» — история никуда не пропала.',
  };
}

export interface ChatEmptyInput {
  /** Кто смотрит: клиент или руководитель. */
  role: 'client' | 'manager';
  /** Переписка ещё загружается — тогда пустоту показывать рано. */
  loading?: boolean;
}

export function chatEmptyCopy({ role, loading }: ChatEmptyInput): EmptyCopy | null {
  if (loading) return null;
  return role === 'client'
    ? {
        title: 'Напишите руководителю',
        description:
          'Это личный канал с руководителем проекта: вопросы по правилам, разбор прогноза, просьба о помощи. Сообщения уходят через сервер и доставляются, когда связь вернётся.',
        hint: 'Ответ обычно приходит в рабочее время.',
      }
    : {
        title: 'Сообщений пока нет',
        description:
          'Участник ещё ничего не написал. Когда напишет — переписка появится здесь, с уведомлением в списке обращений.',
      };
}

/** Список обращений в кабинете: ни один участник ещё не писал. */
export function managerThreadsEmptyCopy(): EmptyCopy {
  return {
    title: 'Обращений пока нет',
    description:
      'Здесь появятся переписки с участниками. Участник пишет из своего приложения — и диалог сразу поднимается в этот список с отметкой о непрочитанном.',
    hint: 'Проверить канал можно тестовым сообщением из карточки участника.',
  };
}

export interface ManagerUsersEmptyInput {
  query: string;
  total: number;
}

export function managerUsersEmptyCopy({ query, total }: ManagerUsersEmptyInput): EmptyCopy {
  if (total === 0) {
    return {
      title: 'Участников пока нет',
      description:
        'Каждый участник регистрируется по одноразовому коду приглашения: код выдаёт руководитель, один код — один человек.',
      hint: 'Раздел «Приглашения» — создать код и передать участнику.',
    };
  }
  return {
    title: 'Никого не нашли',
    description: `По запросу «${query.trim()}» совпадений нет среди ${total} ${plural(total, 'участника', 'участников', 'участников')}.`,
    hint: 'Поиск идёт по логину и имени в профиле — попробуйте часть слова.',
  };
}

/** Русская форма множественного числа: 1 прогноз, 2 прогноза, 5 прогнозов. */
export function plural(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return many;
  if (last === 1) return one;
  if (last >= 2 && last <= 4) return few;
  return many;
}
