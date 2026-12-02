/**
 * `/status` — состояние сервера человеческим языком (v3.29).
 *
 * `/health` — JSON для машин и для скриптов. Владельцу же нужно открыть ссылку
 * с телефона и увидеть «всё в порядке» или «сертификат истекает», без консоли,
 * jq и доступа к серверу. Поэтому страница:
 *
 *  • серверный рендер, без SPA и без внешних ресурсов (шрифты, CDN) — открывается
 *    даже когда сломан JavaScript или сборка клиента;
 *  • сама обновляется (fetch `/status.json`), не мигая и не прокручиваясь вверх;
 *  • по умолчанию публичная, как и `/health`: в ней нет ни секретов, ни имён
 *    пользователей, ни адресов. Если владелец хочет закрыть — `STATUS_TOKEN`.
 *  • крупные элементы и высокий контраст: читается на телефоне на солнце.
 */

export type CheckStatus = 'ok' | 'warn' | 'fail';

export interface StatusCheck {
  id: string;
  title: string;
  status: CheckStatus;
  /** Короткое объяснение: что именно не так или что именно проверено. */
  detail: string;
  /** Что делать, если не ok. Показывается только для warn/fail. */
  hint?: string;
}

export interface StatusLatency {
  route: string;
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

export interface StatusModel {
  app: string;
  version: string;
  commit: string;
  node: string;
  uptimeSec: number;
  generatedAt: number;
  overall: CheckStatus;
  checks: StatusCheck[];
  /** Сводка «в двух строках» — то, что видно первым. */
  headline: string;
  /**
   * Задержки по маршрутам за последние 5 минут (v3.36): p95 нельзя увидеть
   * ни в среднем, ни в логах — только здесь.
   */
  latency?: StatusLatency[];
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function overallStatus(checks: StatusCheck[]): CheckStatus {
  if (checks.some((c) => c.status === 'fail')) return 'fail';
  if (checks.some((c) => c.status === 'warn')) return 'warn';
  return 'ok';
}

export function headlineFor(checks: StatusCheck[], overall: CheckStatus): string {
  const failed = checks.filter((c) => c.status === 'fail');
  const warned = checks.filter((c) => c.status === 'warn');
  if (overall === 'ok') return 'Сервер работает штатно';
  if (overall === 'fail') {
    return failed.length === 1
      ? `Проблема: ${failed[0].title.toLowerCase()}`
      : `Проблем: ${failed.length} — ${failed.map((c) => c.title.toLowerCase()).join(', ')}`;
  }
  return warned.length === 1
    ? `Работает, но есть замечание: ${warned[0].title.toLowerCase()}`
    : `Работает, замечаний: ${warned.length}`;
}

const STATUS_LABEL: Record<CheckStatus, string> = { ok: 'в порядке', warn: 'внимание', fail: 'проблема' };

/** Укоротить длительность: 3 д 4 ч / 2 ч 11 мин / 42 с. */
export function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days} д ${hours} ч`;
  if (hours > 0) return `${hours} ч ${minutes} мин`;
  if (minutes > 0) return `${minutes} мин ${seconds % 60} с`;
  return `${seconds} с`;
}

/** Оценка p95: до 50 мс — хорошо, до 250 мс — терпимо, выше — заметно человеку. */
function latencyTone(p95: number): CheckStatus {
  if (p95 <= 50) return 'ok';
  if (p95 <= 250) return 'warn';
  return 'fail';
}

export function latencyRowHtml(row: StatusLatency): string {
  const tone = latencyTone(row.p95);
  return `<div class="lat-row"><span class="lat-route">${escapeHtml(row.route)}</span><span class="lat-n">${row.count} запр.</span><span class="lat-val ${tone}">${row.p95.toFixed(0)} мс</span></div>`;
}

function renderLatencyRows(rows: StatusLatency[]): string {
  if (rows.length === 0) {
    return '<p class="detail" style="margin-left:0">замеров пока нет — запросы ещё не приходили</p>';
  }
  return rows.map(latencyRowHtml).join('');
}

export function renderStatusPage(model: StatusModel): string {
  const cards = model.checks
    .map((check) => {
      const hint =
        check.status !== 'ok' && check.hint
          ? `<div class="hint"><span class="hint-label">Что делать</span>${escapeHtml(check.hint)}</div>`
          : '';
      return `<article class="card ${check.status}" data-id="${escapeHtml(check.id)}">
        <div class="card-head">
          <span class="dot" aria-hidden="true"></span>
          <h2>${escapeHtml(check.title)}</h2>
          <span class="badge">${STATUS_LABEL[check.status]}</span>
        </div>
        <p class="detail">${escapeHtml(check.detail)}</p>
        ${hint}
      </article>`;
    })
    .join('\n');

  const latencyRows = renderLatencyRows(model.latency ?? []);

  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#05080F">
<title>Опция — статус сервера</title>
<link rel="icon" type="image/svg+xml" href="/icon.svg">
<style>
  :root {
    --bg: #05080F; --card: #0F172A; --card-2: #131C31; --line: #24324D;
    --text: #E2E8F0; --dim: #94A3B8; --ok: #34D399; --warn: #FBBF24; --fail: #F87171;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 16px 14px 40px;
    background: radial-gradient(90% 50% at 50% 0%, #0E1B33 0%, #05080F 60%);
    color: var(--text); font: 15px/1.45 'Inter', -apple-system, 'Roboto', 'Segoe UI', sans-serif;
    -webkit-text-size-adjust: 100%;
  }
  .wrap { max-width: 620px; margin: 0 auto; }
  header { display: flex; align-items: center; gap: 10px; margin-bottom: 14px; }
  header img { width: 34px; height: 34px; }
  .brand { font-weight: 900; letter-spacing: .16em; font-size: 13px; }
  .sub { font-size: 11px; color: var(--dim); }
  .hero {
    border-radius: 18px; padding: 16px; margin-bottom: 16px;
    background: linear-gradient(160deg, var(--card-2), var(--card));
    border: 1px solid var(--line);
    box-shadow: 0 20px 40px -32px #000;
  }
  .hero.ok { border-color: #15803D66; }
  .hero.warn { border-color: #B4530966; }
  .hero.fail { border-color: #B91C1C88; }
  .hero h1 { margin: 0 0 6px; font-size: 20px; line-height: 1.25; }
  .hero .meta { font-size: 12px; color: var(--dim); }
  .hero .meta b { color: var(--text); font-weight: 600; }
  .pulse { width: 9px; height: 9px; border-radius: 999px; display: inline-block; margin-right: 7px; }
  .ok .pulse, .dot.ok { background: var(--ok); box-shadow: 0 0 0 4px #34d39922; }
  .warn .pulse, .dot.warn { background: var(--warn); box-shadow: 0 0 0 4px #fbbf2422; }
  .fail .pulse, .dot.fail { background: var(--fail); box-shadow: 0 0 0 4px #f8717122; }
  .card { border-radius: 14px; padding: 12px 13px; margin-bottom: 9px;
          background: var(--card); border: 1px solid var(--line); }
  .card.fail { border-color: #B91C1C66; background: #1B0F14; }
  .card.warn { border-color: #B4530966; }
  .card-head { display: flex; align-items: center; gap: 8px; }
  .dot { width: 8px; height: 8px; border-radius: 999px; flex: 0 0 auto; }
  .card-head h2 { margin: 0; font-size: 14px; font-weight: 700; flex: 1; }
  .badge { font-size: 10px; text-transform: uppercase; letter-spacing: .06em; color: var(--dim); }
  .detail { margin: 6px 0 0 16px; font-size: 12.5px; color: #CBD5E1; }
  .hint { margin: 8px 0 0 16px; font-size: 12px; color: #FDE68A;
          background: #42200666; border: 1px solid #B4530933; border-radius: 9px; padding: 7px 9px; }
  .hint-label { display: block; font-size: 9.5px; text-transform: uppercase; letter-spacing: .08em; color: #FCD34D; margin-bottom: 2px; }
  footer { margin-top: 18px; font-size: 11px; color: var(--dim); display: flex; gap: 12px; flex-wrap: wrap; align-items: center; }
  footer a { color: #7DD3FC; text-decoration: none; }
  button {
    font: inherit; font-size: 12px; color: var(--text); background: var(--card-2);
    border: 1px solid var(--line); border-radius: 10px; padding: 6px 11px; cursor: pointer;
  }
  button:active { transform: scale(.98); }
  .stale { opacity: .55; }
  .latency { margin: 6px 0 4px; }
  .latency h2 { margin: 0 0 8px; font-size: 13px; letter-spacing: .04em; text-transform: uppercase; color: var(--dim); }
  .sub-inline { text-transform: none; letter-spacing: 0; font-weight: 400; font-size: 11px; }
  .lat-row { display: flex; align-items: baseline; gap: 8px; padding: 6px 0; border-bottom: 1px solid #1B2640; }
  .lat-row:last-child { border-bottom: 0; }
  .lat-route { flex: 1; font-size: 12px; color: #CBD5E1; overflow-wrap: anywhere; }
  .lat-val { font-variant-numeric: tabular-nums; font-size: 13px; font-weight: 700; }
  .lat-val.ok { color: var(--ok); } .lat-val.warn { color: var(--warn); } .lat-val.fail { color: var(--fail); }
  .lat-n { font-size: 10.5px; color: var(--dim); min-width: 44px; text-align: right; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <img src="/icon.svg" alt="">
    <div>
      <div class="brand">ОПЦИЯ</div>
      <div class="sub">состояние сервера</div>
    </div>
  </header>

  <section class="hero ${model.overall}" id="hero">
    <h1><span class="pulse"></span>${escapeHtml(model.headline)}</h1>
    <div class="meta">
      версия <b>${escapeHtml(model.version)}</b> · сборка <b>${escapeHtml(model.commit.slice(0, 7))}</b>
      · работает <b>${escapeHtml(formatUptime(model.uptimeSec))}</b>
      · Node ${escapeHtml(model.node)}
    </div>
    <div class="meta" style="margin-top:4px">
      обновлено <b id="updated">${new Date(model.generatedAt).toLocaleTimeString('ru-RU')}</b>
    </div>
  </section>

  <div id="checks">
${cards}
  </div>

  <section class="latency" id="latency">
    <h2>Задержки запросов <span class="sub-inline">p95 за 5 минут</span></h2>
    ${latencyRows}
  </section>

  <footer>
    <button type="button" id="refresh">Обновить</button>
    <span id="hint">страница обновляется сама каждые 20 с</span>
    <a href="/api/v1/health">/health (JSON)</a>
    <a href="/metrics">/metrics</a>
  </footer>
</div>

<script>
  // Обновление без перезагрузки: страница не мигает и не сбрасывает прокрутку.
  // Если JS выключен — остаётся серверный рендер, он уже актуален.
  const LABEL = { ok: 'в порядке', warn: 'внимание', fail: 'проблема' };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

  function paint(model) {
    const hero = document.getElementById('hero');
    hero.className = 'hero ' + model.overall;
    hero.querySelector('h1').innerHTML = '<span class="pulse"></span>' + esc(model.headline);
    document.getElementById('updated').textContent = new Date(model.generatedAt).toLocaleTimeString('ru-RU');
    document.getElementById('checks').innerHTML = model.checks.map((c) => {
      const hint = c.status !== 'ok' && c.hint
        ? '<div class="hint"><span class="hint-label">Что делать</span>' + esc(c.hint) + '</div>' : '';
      return '<article class="card ' + c.status + '">' +
        '<div class="card-head"><span class="dot"></span><h2>' + esc(c.title) + '</h2>' +
        '<span class="badge">' + LABEL[c.status] + '</span></div>' +
        '<p class="detail">' + esc(c.detail) + '</p>' + hint + '</article>';
    }).join('');
    const lat = model.latency || [];
    document.getElementById('latency').innerHTML =
      '<h2>Задержки запросов <span class="sub-inline">p95 за 5 минут</span></h2>' +
      (lat.length === 0
        ? '<p class="detail" style="margin-left:0">замеров пока нет — запросы ещё не приходили</p>'
        : lat.map((r) => {
            const tone = r.p95 <= 50 ? 'ok' : r.p95 <= 250 ? 'warn' : 'fail';
            return '<div class="lat-row"><span class="lat-route">' + esc(r.route) + '</span>' +
              '<span class="lat-n">' + r.count + ' запр.</span>' +
              '<span class="lat-val ' + tone + '">' + Math.round(r.p95) + ' мс</span></div>';
          }).join(''));
    document.getElementById('hint').textContent = 'обновлено только что';
  }

  async function refresh() {
    try {
      const response = await fetch('/status.json', { headers: { accept: 'application/json' } });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      paint(await response.json());
    } catch (error) {
      // Тихо: страница остаётся с прошлыми данными, подпись гаснет — видно,
      // что данные несвежие, но паники на экране нет.
      document.getElementById('hint').textContent = 'не удалось обновить — данные выше';
    }
  }

  document.getElementById('refresh').addEventListener('click', refresh);
  setInterval(refresh, 20000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refresh();
  });
</script>
</body>
</html>`;
}
