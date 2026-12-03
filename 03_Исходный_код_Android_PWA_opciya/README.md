# «Опция» — учебный тренажёр прогнозов

Два приложения в одном проекте: телефонное приложение участника и кабинет
руководителя. Прогноз «выше / ниже / коридор» на срок от 30 секунд до 6 часов,
живой график, сигналы алгоритма, личный чат. Баллы виртуальные — реальных денег
и платежей здесь нет.

**Показ, экраны и «попробовать за минуту» → [`docs/SHOWCASE.md`](docs/SHOWCASE.md)**

<img src="docs/screenshots/02-chart.png" width="260" alt="График приложения «Опция»">

## Быстрый старт

```bash
npm install
npm run dev          # API на :3001 + клиент на :5173
```

- участник — `http://localhost:5173` (на стенде вход по демо-инвайту);
- руководитель — `http://localhost:5173/manager` (демо-код `DEMO-MANAGER`
  при `ALLOW_DEMO_MANAGER=1` вне прода);
- состояние сервера — `http://localhost:3001/status`, метрики — `/metrics`.

## Проверки

```bash
npm run build            # типы + сборка
npx vitest run           # 340+ тестов
npm run audit            # браузерный аудит сценариев (нужен стенд)
npm run audit:a11y       # доступность: axe-core, 12 экранов
npm run screenshots      # переснять экраны в docs/screenshots
node scripts/loadtest.mjs --users 1000 --ws 200
```

## Документы

| Файл | О чём |
| --- | --- |
| [`docs/SHOWCASE.md`](docs/SHOWCASE.md) | витрина: что умеет, как попробовать, экраны |
| [`ANDROID_APK.md`](ANDROID_APK.md) | PWA и сборка APK |
| `../deploy/MOBILE_DEPLOY.md` | как поднять на сервере и собрать APK с адресом API |
| `docs/AUDIT_v3.36.md` | цели нажатия и задержки |
| `docs/PERF_v3.35.md` | ускорение записи прогноза (p95 335 → 18 мс) |
| `docs/AUDIT_v3.34.md` | контраст тем через axe-core |
| `docs/AUDIT_v3.33.md` | полный аудит приложений |
| `docs/ADR-001-hosting-1000-users.md` | выбор хранилища под 1000 пользователей |
| `../00_README_ПЕРЕДАЧА_АГЕНТУ.md` | история решений, §1–§47 |
