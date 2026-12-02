/**
 * Метрики в формате Prometheus (v3.29).
 *
 * Без `prom-client`: нужен ровно один формат — текстовый exposition, и он
 * помещается в сто строк. Зависимость добавила бы 300 КБ и обновления ради
 * `# HELP`/`# TYPE`.
 *
 * Правила, которые важны больше полноты:
 *  • **кардинальность под контролем.** Метка `route` — это шаблон маршрута
 *    (`/api/v1/manager/users/:id`), а не URL: иначе каждый id создаёт новую
 *    серию и Prometheus лопается по памяти. Число серий ограничено, остаток
 *    сваливается в `route="other"`;
 *  • **никаких секретов и имён пользователей** в метках — только метод, шаблон,
 *    код ответа;
 *  • `/metrics` сам себя не считает, иначе график запросов состоял бы из скрейпов.
 */

export type MetricType = 'counter' | 'gauge';

interface Series {
  name: string;
  help: string;
  type: MetricType;
  /** Ключ меток в стабильном виде: `method="GET",route="/api/v1/health",status="200"`. */
  labels: string;
  value: number;
}

/** Предохранитель от кардинальности: столько серий маршрутов максимум. */
const MAX_ROUTE_SERIES = 120;

/**
 * Границы бакетов гистограммы длительности запросов, секунды (v3.36).
 *
 * До этого в `/metrics` были только `_sum` и `_count` — то есть среднее. А
 * среднее по задержкам бесполезно: одна запись прогноза на 1,6 с в потоке из
 * сотни быстрых запросов почти не меняет среднее, но именно её и видит человек.
 * Нужен p95/p99, а считается он только по гистограмме. Границы подобраны под
 * этот сервер: 5 мс — чтение, 50–250 мс — запись под нагрузкой, 1 с и выше —
 * тревога.
 */
export const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

/**
 * Свежие замеры для страницы статуса: окно и предел выборки на маршрут.
 *
 * 400 замеров на маршрут хватает, чтобы p95 не скакал от одного медленного
 * запроса, а память ограничена: 120 маршрутов × 400 × 16 байт ≈ 0,8 МБ.
 */
export const LATENCY_WINDOW_MS = 5 * 60_000;
const LATENCY_MAX_SAMPLES = 400;

/** Строка сводки задержек — то, что показывает `/status`. */
export interface LatencyRow {
  route: string;
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

interface HistogramState {
  /** Накопленные счётчики по бакетам (кумулятивные, как требует формат). */
  buckets: number[];
  sum: number;
  count: number;
}

/** Квантиль по отсортированному массиву (метод ближайшего ранга). */
export function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[index];
}

function formatValue(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (Number.isInteger(value)) return String(value);
  // Prometheus принимает экспоненциальную запись; 6 знаков хватает и для
  // секунд, и для байтов.
  return Number(value.toFixed(6)).toString();
}

/** Экранирование значения метки по спецификации exposition-формата. */
function escapeLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

export class MetricsRegistry {
  private readonly series = new Map<string, Series>();
  private readonly routes = new Set<string>();
  /** Маршруты, которые не влезли в лимит, учитываются как `other`. */
  private overflowed = false;
  /** Гистограммы длительности по маршрутам (v3.36). */
  private readonly histograms = new Map<string, HistogramState>();
  /** Последние замеры для p95 на странице статуса. */
  private readonly recent = new Map<string, Array<{ t: number; ms: number }>>();

  /** Прибавка к счётчику (или установка значения гейджа). */
  add(
    name: string,
    help: string,
    type: MetricType,
    labels: Record<string, string>,
    value: number,
  ): void {
    const labelKey = Object.keys(labels)
      .sort()
      .map((key) => `${key}="${escapeLabel(labels[key])}"`)
      .join(',');
    const key = `${name}{${labelKey}}`;
    const existing = this.series.get(key);
    if (existing) {
      existing.value = type === 'counter' ? existing.value + value : value;
      return;
    }
    this.series.set(key, { name, help, type, labels: labelKey, value });
  }

  increment(name: string, help: string, labels: Record<string, string>, by = 1): void {
    this.add(name, help, 'counter', labels, by);
  }

  /** Маршрут для метки: шаблон пути express или `unmatched`. */
  private routeLabel(route: string): string {
    if (this.routes.has(route)) return route;
    if (this.routes.size >= MAX_ROUTE_SERIES) {
      this.overflowed = true;
      return 'other';
    }
    this.routes.add(route);
    return route;
  }

  /**
   * Учёт HTTP-запроса. Вызывается по `finish`, поэтому длительность — реальная,
   * включая отправку тела клиенту.
   */
  observeRequest(method: string, route: string, status: number, durationMs: number): void {
    const label = this.routeLabel(route);
    this.increment('opciya_http_requests_total', 'HTTP-запросы по маршрутам', {
      method,
      route: label,
      status: String(status),
    });

    // Гистограмма: счётчики кумулятивные, поэтому замер попадает во все
    // бакеты, начиная со своего.
    const seconds = durationMs / 1000;
    let histogram = this.histograms.get(label);
    if (!histogram) {
      histogram = { buckets: new Array(DURATION_BUCKETS.length).fill(0), sum: 0, count: 0 };
      this.histograms.set(label, histogram);
    }
    for (let i = 0; i < DURATION_BUCKETS.length; i += 1) {
      if (seconds <= DURATION_BUCKETS[i]) histogram.buckets[i] += 1;
    }
    histogram.sum += seconds;
    histogram.count += 1;

    // Окно для страницы статуса: старые замеры вытесняются по времени и по длине.
    const samples = this.recent.get(label) ?? [];
    samples.push({ t: Date.now(), ms: durationMs });
    if (samples.length > LATENCY_MAX_SAMPLES) samples.shift();
    this.recent.set(label, samples);
  }

  /**
   * Сводка задержек по маршрутам за окно — для `/status` и `/status.json`.
   * Строки сортируются по p95: сверху то, что может мешать человеку.
   */
  latencySnapshot(windowMs: number = LATENCY_WINDOW_MS, limit = 8): LatencyRow[] {
    const now = Date.now();
    const rows: LatencyRow[] = [];
    for (const [route, samples] of this.recent) {
      const fresh = samples.filter((sample) => now - sample.t <= windowMs).map((s) => s.ms);
      if (fresh.length === 0) continue;
      fresh.sort((a, b) => a - b);
      rows.push({
        route,
        count: fresh.length,
        p50: Math.round(quantile(fresh, 0.5) * 10) / 10,
        p95: Math.round(quantile(fresh, 0.95) * 10) / 10,
        p99: Math.round(quantile(fresh, 0.99) * 10) / 10,
        max: Math.round(fresh[fresh.length - 1] * 10) / 10,
      });
    }
    rows.sort((a, b) => b.p95 - a.p95 || b.count - a.count);
    return rows.slice(0, limit);
  }

  /** Текущее значение серии — для тестов и страницы статуса. */
  value(name: string, labels: Record<string, string> = {}): number {
    const labelKey = Object.keys(labels)
      .sort()
      .map((key) => `${key}="${escapeLabel(labels[key])}"`)
      .join(',');
    return this.series.get(`${name}{${labelKey}}`)?.value ?? 0;
  }

  get routeSeriesCount(): number {
    return this.routes.size;
  }

  get hasOverflow(): boolean {
    return this.overflowed;
  }

  /**
   * Текст в формате Prometheus. Гейджи (uptime, память, счётчики стора)
   * передаются функцией: они считаются в момент скрейпа, а не копятся.
   */
  render(
    gauges: Array<{
      name: string;
      help: string;
      value: number | (() => number);
      /** Метки, например версия сборки в `opciya_build_info`. */
      labels?: Record<string, string>;
    }> = [],
  ): string {
    const lines: string[] = [];
    const emitted = new Set<string>();

    for (const gauge of gauges) {
      const value = typeof gauge.value === 'function' ? gauge.value() : gauge.value;
      if (!emitted.has(gauge.name)) {
        // По конвенции Prometheus имя с `_total` — счётчик, и объявлять его
        // gauge значит получить замечание линтера в каждом скрейпе.
        const type = gauge.name.endsWith('_total') ? 'counter' : 'gauge';
        lines.push(`# HELP ${gauge.name} ${gauge.help}`);
        lines.push(`# TYPE ${gauge.name} ${type}`);
        emitted.add(gauge.name);
      }
      const labels = gauge.labels
        ? Object.keys(gauge.labels)
            .sort()
            .map((key) => `${key}="${escapeLabel(gauge.labels![key])}"`)
            .join(',')
        : '';
      lines.push(labels ? `${gauge.name}{${labels}} ${formatValue(value)}` : `${gauge.name} ${formatValue(value)}`);
    }

    // HELP/TYPE — один раз на метрику, затем все её серии.
    const byName = new Map<string, Series[]>();
    for (const item of this.series.values()) {
      if (emitted.has(item.name)) continue;
      const list = byName.get(item.name) ?? [];
      list.push(item);
      byName.set(item.name, list);
    }

    for (const [name, list] of [...byName.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      lines.push(`# HELP ${name} ${list[0].help}`);
      lines.push(`# TYPE ${name} ${list[0].type}`);
      for (const item of list.sort((a, b) => a.labels.localeCompare(b.labels))) {
        lines.push(item.labels ? `${name}{${item.labels}} ${formatValue(item.value)}` : `${name} ${formatValue(item.value)}`);
      }
    }

    // Гистограмма длительности: имя с суффиксами _bucket/_sum/_count и
    // обязательным бакетом `+Inf` — иначе Prometheus считает гистограмму битой.
    if (this.histograms.size > 0) {
      lines.push('# HELP opciya_http_request_duration_seconds Длительность HTTP-запросов, секунды');
      lines.push('# TYPE opciya_http_request_duration_seconds histogram');
      for (const [route, histogram] of [...this.histograms.entries()].sort((a, b) =>
        a[0].localeCompare(b[0]),
      )) {
        const routeLabel = `route="${escapeLabel(route)}"`;
        DURATION_BUCKETS.forEach((le, index) => {
          lines.push(
            `opciya_http_request_duration_seconds_bucket{${routeLabel},le="${le}"} ${histogram.buckets[index]}`,
          );
        });
        lines.push(`opciya_http_request_duration_seconds_bucket{${routeLabel},le="+Inf"} ${histogram.count}`);
        lines.push(`opciya_http_request_duration_seconds_sum{${routeLabel}} ${formatValue(histogram.sum)}`);
        lines.push(`opciya_http_request_duration_seconds_count{${routeLabel}} ${histogram.count}`);
      }
    }

    return `${lines.join('\n')}\n`;
  }

  /** Сброс — только для тестов. */
  reset(): void {
    this.series.clear();
    this.routes.clear();
    this.overflowed = false;
    this.histograms.clear();
    this.recent.clear();
  }
}

/** Один реестр на процесс: метрики должны быть общими для всех маршрутов. */
export const metrics = new MetricsRegistry();

/**
 * Промежуточный слой express: считает запросы и их длительность.
 *
 * `req.route.path` доступен только после маршрутизации, поэтому обработчик
 * вешается на `finish`, а не на `close`: `close` срабатывает и при обрыве
 * соединения клиентом, из-за чего метрики «двоились» бы.
 */
export function metricsMiddleware(registry: MetricsRegistry = metrics) {
  return (
    req: { method: string; baseUrl?: string; path: string; route?: { path?: string } },
    res: {
      statusCode: number;
      on: (event: 'finish', listener: () => void) => void;
    },
    next: () => void,
  ) => {
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const path = req.path.split('?')[0];
      if (path === '/metrics' || path === '/status' || path === '/status.json') return;
      const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
      const routePath = req.route?.path;
      const route = routePath ? `${req.baseUrl ?? ''}${routePath}` : 'unmatched';
      registry.observeRequest(req.method, route, res.statusCode, durationMs);
    });
    next();
  };
}
