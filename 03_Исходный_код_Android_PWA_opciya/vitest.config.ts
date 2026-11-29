import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Интеграционные тесты поднимают реальный сервер и ждут экспирацию 30-секундного
    // прогноза, поэтому таймауты щедрые, а файлы идут последовательно —
    // иначе несколько инстансов конкурируют за один и тот же каталог данных.
    testTimeout: 90_000,
    hookTimeout: 90_000,
    pool: 'forks',
    fileParallelism: false,
    silent: false,
  },
});
