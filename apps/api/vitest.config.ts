import { defineConfig } from 'vitest/config';

// Конфиг тестов API. Тесты гоняются против ИЗОЛИРОВАННОЙ БД avateam_test (env
// DATABASE_URL/APP_DATABASE_URL задаёт скрипт `test` в package.json), а не против
// живой БД с реальными данными. Coverage — v8 по src (без openapi/тестов).
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts', 'ee/**/*.test.ts'],
    hookTimeout: 30_000,
    /*
     * Интеграционные сьюты идут против ОДНОЙ БД (avateam_test — копия боевого
     * масштаба). По воркеру на каждое ядро (16) они встают в очередь на
     * Postgres: запросы хроники по полумиллиону строк под такой нагрузкой не
     * укладывались даже в минутный таймаут, и сьют флакал. Шесть форков —
     * предел, при котором тяжёлые запросы ещё вписываются в таймауты.
     */
    poolOptions: {
      forks: { minForks: 1, maxForks: 6 },
    },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      reportsDirectory: './coverage',
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.test.ts',
        'src/**/__tests__/**',
        'src/openapi.ts',       // декларативная спецификация — не покрываем юнитами
        'src/server.ts',        // composition root (покрывается интеграционными/E2E)
      ],
    },
  },
});
