/**
 * Test safety rails. Database tests only ever run against TEST_DATABASE_URL, and only when
 * the database name contains "test". Any ambient DATABASE_URL / SQL_* variables (which could
 * point at production) are removed so the app code can never connect to them.
 */
const testUrl = process.env['TEST_DATABASE_URL'];

for (const key of ['DATABASE_URL', 'SQL_HOST', 'SQL_USER', 'SQL_PASSWORD', 'SQL_DB_NAME', 'SQL_SSL']) {
  delete process.env[key];
}

if (testUrl) {
  const dbName = new URL(testUrl).pathname.replace(/^\//, '');
  if (!/test/i.test(dbName)) {
    throw new Error(
      `Refusing to run tests: TEST_DATABASE_URL database "${dbName}" must contain "test" in its name.`,
    );
  }
  process.env['DATABASE_URL'] = testUrl;
}

process.env['GEMINI_API_KEY'] = 'test-key-not-real';
process.env['AGENT_RETRY_BASE_DELAY_MS'] = '1';
