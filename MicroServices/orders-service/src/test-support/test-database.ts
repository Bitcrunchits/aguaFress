export const ORDERS_TEST_DATABASE_NAME = 'agua_orders_test';
export const DEFAULT_ORDERS_TEST_DATABASE_URL = 'postgresql://postgres:postgres@localhost:5433/agua_orders_test';

/**
 * Resolves and validates the disposable orders test database URL.
 * Refuses any target whose database name is not agua_orders_test.
 */
export function resolveOrdersTestDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const candidate = env.ORDERS_TEST_DATABASE_URL ?? env.DATABASE_URL ?? DEFAULT_ORDERS_TEST_DATABASE_URL;
  return assertDisposableDatabaseUrl(candidate, ORDERS_TEST_DATABASE_NAME);
}

export function assertDisposableDatabaseUrl(rawUrl: string, expectedName: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Test database URL is not a valid PostgreSQL URL');
  }

  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new Error(`Unsupported test database protocol: ${parsed.protocol}`);
  }

  const databaseName = parsed.pathname.replace(/^\//, '');
  if (databaseName !== expectedName) {
    throw new Error(
      `Refusing to use database "${databaseName}": this spec is restricted to disposable database "${expectedName}"`,
    );
  }

  return rawUrl;
}

/**
 * Points Prisma at the disposable test database before any PrismaClient is constructed.
 * Must be called before compiling the Nest testing module.
 */
export function configureOrdersTestDatabase(env: NodeJS.ProcessEnv = process.env): string {
  const url = resolveOrdersTestDatabaseUrl(env);
  env.DATABASE_URL = url;
  return url;
}
