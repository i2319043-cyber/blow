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
    this.increment(
      'opciya_http_request_duration_seconds_sum',
      'Суммарная длительность HTTP-запросов, секунды',
      { route: label },
      durationMs / 1000,
    );
    this.increment('opciya_http_request_duration_seconds_count', 'Количество измеренных запросов', {
      route: label,
    });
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

    return `${lines.join('\n')}\n`;
  }

  /** Сброс — только для тестов. */
  reset(): void {
    this.series.clear();
    this.routes.clear();
    this.overflowed = false;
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
