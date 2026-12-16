import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig(async () => {
  const migrations = await readD1Migrations('./migrations');
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          // Off unless a test turns it on, whatever wrangler.jsonc says.
          bindings: { DEVICE_APPROVAL: '', TEST_MIGRATIONS: migrations, ALLOW_TEST_SIGN_IN: '1', ADMIN_PASSWORD: 'admin-test' },
        },
      }),
    ],
    test: { setupFiles: ['./test/apply-migrations.ts'] },
  };
});
