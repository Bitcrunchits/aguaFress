export const USUARIO_TEST_DATABASE_NAME = 'agua_usuario_test';
export const DEFAULT_USUARIO_TEST_DATABASE_URL =
  'postgresql://postgres:postgres@localhost:5433/agua_usuario_test';

function parseDatabaseUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Test database URL is not a valid PostgreSQL URL');
  }

  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new Error(`Unsupported test database protocol: ${parsed.protocol}`);
  }

  return parsed;
}

function databaseNameOf(rawUrl: string): string {
  return parseDatabaseUrl(rawUrl).pathname.replace(/^\//, '');
}

/**
 * True only when an explicit test/env DATABASE_URL targets the disposable
 * usuario acceptance database. No fallback on purpose: an unset URL never
 * enables the real-DB spec.
 */
export function isDisposableDatabaseTarget(env: NodeJS.ProcessEnv = process.env): boolean {
  const candidate = env.USUARIO_TEST_DATABASE_URL ?? env.DATABASE_URL;
  if (!candidate) return false;
  try {
    return databaseNameOf(candidate) === USUARIO_TEST_DATABASE_NAME;
  } catch {
    return false;
  }
}

/**
 * Resolves and validates the disposable usuario test database URL.
 * Refuses any target whose database name is not agua_usuario_test.
 */
export function resolveUsuarioTestDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const candidate =
    env.USUARIO_TEST_DATABASE_URL ?? env.DATABASE_URL ?? DEFAULT_USUARIO_TEST_DATABASE_URL;
  const databaseName = databaseNameOf(candidate);

  if (databaseName !== USUARIO_TEST_DATABASE_NAME) {
    throw new Error(
      `Refusing to use database "${databaseName}": this spec is restricted to disposable database "${USUARIO_TEST_DATABASE_NAME}"`,
    );
  }

  return candidate;
}

/**
 * Points Prisma at the disposable test database before any PrismaClient is
 * constructed. Must be called before compiling the Nest testing module.
 */
export function configureUsuarioTestDatabase(env: NodeJS.ProcessEnv = process.env): string {
  const url = resolveUsuarioTestDatabaseUrl(env);
  env.DATABASE_URL = url;
  return url;
}
