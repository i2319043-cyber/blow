import { describe, expect, it } from 'vitest';
import {
  chatEmptyCopy,
  historyEmptyCopy,
  managerThreadsEmptyCopy,
  managerUsersEmptyCopy,
  plural,
  signalsEmptyCopy,
} from '../../src/utils/emptyStates';

describe('plural', () => {
  it('склоняет по русским правилам', () => {
    expect(plural(1, 'прогноз', 'прогноза', 'прогнозов')).toBe('прогноз');
    expect(plural(3, 'прогноз', 'прогноза', 'прогнозов')).toBe('прогноза');
    expect(plural(11, 'прогноз', 'прогноза', 'прогнозов')).toBe('прогнозов');
    expect(plural(21, 'прогноз', 'прогноза', 'прогнозов')).toBe('прогноз');
    expect(plural(0, 'прогноз', 'прогноза', 'прогнозов')).toBe('прогнозов');
    expect(plural(112, 'прогноз', 'прогноза', 'прогнозов')).toBe('прогнозов');
  });
});

describe('signalsEmptyCopy', () => {
  it('без сигналов объясняет работу движка, а не винит фильтры', () => {
    const copy = signalsEmptyCopy({ total: 0, symbolFilter: 'ALL', dirFilter: 'ALL' });
    expect(copy.title).toBe('Сигналов пока нет');
    expect(copy.description).toContain('закрытую свечу');
    expect(copy.hint).toContain('22:00');
  });

  it('при узких фильтрах называет их и подсказывает снять', () => {
    const copy = signalsEmptyCopy({ total: 7, symbolFilter: 'EURUSD', dirFilter: 'HIGHER' });
    expect(copy.title).toBe('По вашим фильтрам совпадений нет');
    expect(copy.description).toContain('пара EURUSD');
    expect(copy.description).toContain('«Выше»');
    expect(copy.description).toContain('7 сигналов');
    expect(copy.hint).toContain('Снимите');
  });

  it('считает форму слова по числу сигналов', () => {
    expect(signalsEmptyCopy({ total: 1, symbolFilter: 'ALL', dirFilter: 'ALL' }).description).toContain(
      '1 сигнал,',
    );
    expect(signalsEmptyCopy({ total: 2, symbolFilter: 'ALL', dirFilter: 'ALL' }).description).toContain(
      '2 сигнала,',
    );
    expect(signalsEmptyCopy({ total: 5, symbolFilter: 'ALL', dirFilter: 'ALL' }).description).toContain(
      '5 сигналов,',
    );
  });
});

describe('historyEmptyCopy', () => {
  it('пустая история ведёт на вкладку «График»', () => {
    const copy = historyEmptyCopy({
      total: 0,
      symbolFilter: 'ALL',
      statusFilter: 'ALL',
      dirFilter: 'ALL',
    });
    expect(copy.title).toBe('Здесь появится ваша история');
    expect(copy.hint).toContain('График');
  });

  it('при фильтрах перечисляет статус по-русски, а не кодом', () => {
    const copy = historyEmptyCopy({
      total: 12,
      symbolFilter: 'ALL',
      statusFilter: 'WON',
      dirFilter: 'CORRIDOR',
    });
    expect(copy.description).toContain('выигранные');
    expect(copy.description).toContain('«Коридор»');
    expect(copy.description).not.toContain('WON');
    expect(copy.hint).toContain('«Все»');
  });
});

describe('chatEmptyCopy', () => {
  it('пока грузится — пустоту не показываем', () => {
    expect(chatEmptyCopy({ role: 'client', loading: true })).toBeNull();
  });

  it('клиенту объясняет, кто на другой стороне', () => {
    const copy = chatEmptyCopy({ role: 'client' });
    expect(copy?.title).toBe('Напишите руководителю');
    expect(copy?.description).toContain('руководителем');
  });

  it('руководителю — что участник ещё не писал', () => {
    expect(chatEmptyCopy({ role: 'manager' })?.title).toBe('Сообщений пока нет');
  });
});

describe('managerThreadsEmptyCopy', () => {
  it('объясняет, что список наполнится, когда участник напишет', () => {
    const copy = managerThreadsEmptyCopy();
    expect(copy.title).toBe('Обращений пока нет');
    expect(copy.description).toContain('участниками');
    expect(copy.hint).toBeTruthy();
  });
});

describe('managerUsersEmptyCopy', () => {
  it('без участников ведёт в приглашения', () => {
    const copy = managerUsersEmptyCopy({ query: '', total: 0 });
    expect(copy.title).toBe('Участников пока нет');
    expect(copy.hint).toContain('Приглашения');
  });

  it('при поиске показывает, что искали, и сколько всего участников', () => {
    const copy = managerUsersEmptyCopy({ query: '  иван ', total: 25 });
    expect(copy.title).toBe('Никого не нашли');
    expect(copy.description).toContain('«иван»');
    expect(copy.description).toContain('25 участников');
  });
});
