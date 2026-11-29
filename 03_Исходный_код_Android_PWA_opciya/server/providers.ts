/**
 * Реестр бесплатных источников рыночных данных (Этап 2, п.2).
 *
 * Единая точка правды: какой источник обслуживает какой инструмент и с какой
 * частотой он обновляется. Ядро (marketData, signalEngine, corridorEngine)
 * работает с абстракцией «провайдер + канал обновления», а не с именами
 * конкретных сервисов, поэтому добавление нового бесплатного источника —
 * это регистрация здесь + маппинг символов.
 *
 * Транспорт (WS-подключение Kraken, REST-опросы) остаётся в MarketDataHub:
 * реестр описывает контракт источника и его состояние для API/UI.
 */

export type RefreshCadence = 'STREAM' | 'POLL_20S' | 'DAILY';
export type ProviderTransport = 'WS' | 'REST';

export interface MarketDataProvider {
  /** Технический идентификатор (возвращается в API и логах). */
  id: string;
  /** Человекочитаемое название для UI. */
  label: string;
  /** Как доставляются данные. */
  transport: ProviderTransport;
  /** Частота обновления, которую видит пользователь. */
  cadence: RefreshCadence;
  /** Символы приложения, которые обслуживает провайдер. */
  symbols: string[];
  /** Короткое пояснение для экрана статуса. */
  description: string;
}

/** Kraken Public WebSocket v2 — криптовалюты, поток сделок. */
const KRAKEN: MarketDataProvider = {
  id: 'kraken-ws-v2',
  label: 'Kraken (публичный WS)',
  transport: 'WS',
  cadence: 'STREAM',
  symbols: [
    'EUR/USD',
    'GBP/USD',
    'USD/CHF',
    'AUD/USD',
    'USD/CAD',
    'EUR/GBP',
    'BTC/USD',
    'XAU/USD',
  ],
  description:
    'Поток сделок в реальном времени, бесплатный публичный канал. Золото — через PAXG с добором из GoldAPI.',
};

/** ECB Frankfurter — дневные референсные курсы EUR. */
const FRANKFURTER: MarketDataProvider = {
  id: 'ecb-frankfurter',
  label: 'ECB Frankfurter',
  transport: 'REST',
  cadence: 'DAILY',
  symbols: ['USD/JPY'],
  description: 'Официальные дневные референсы ЕЦБ, без интрадей-движения.',
};

/** GoldAPI — драгметаллы, опрос раз в 20 секунд. */
const GOLD_API: MarketDataProvider = {
  id: 'goldapi-public',
  label: 'GoldAPI (публичный)',
  transport: 'REST',
  cadence: 'POLL_20S',
  symbols: ['XAG/USD'],
  description: 'Серебро опрашивается раз в 20 секунд, котировка сглажена.',
};

export const PROVIDERS: MarketDataProvider[] = [KRAKEN, FRANKFURTER, GOLD_API];

export function getProviderForSymbol(symbol: string): MarketDataProvider | undefined {
  return PROVIDERS.find((p) => p.symbols.includes(symbol));
}

/** Частота обновления инструмента по реестру (fallback — поток). */
export function cadenceForSymbol(symbol: string): RefreshCadence {
  return getProviderForSymbol(symbol)?.cadence ?? 'STREAM';
}

export function providerById(id: string): MarketDataProvider | undefined {
  return PROVIDERS.find((p) => p.id === id);
}

/** Снимок реестра для GET /api/v1/providers. */
export function providersSnapshot(): MarketDataProvider[] {
  return PROVIDERS.map((p) => ({ ...p, symbols: [...p.symbols] }));
}
