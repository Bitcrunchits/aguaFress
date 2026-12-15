import type { PrismaService } from '../common/prisma/prisma.service';

/**
 * Wrappers around a real PrismaService that keep executing real SQL against the
 * disposable database while instrumenting the dispatch shape (call counters) or
 * injecting a failure at a specific point inside the transaction.
 */

export interface PrismaCallCounts {
  transactions: number;
  linkReads: number;
  linkClaims: number;
  carteraUpserts: number;
  auditCreates: number;
}

type AnyFn = (...args: unknown[]) => unknown;

function countDelegate(
  delegate: unknown,
  onCall: (method: string) => void,
): unknown {
  return new Proxy(delegate as Record<string, unknown>, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        onCall(String(prop));
        return (value as AnyFn).apply(target, args);
      };
    },
  });
}

function wrapTransactionClient(tx: unknown, counts: PrismaCallCounts): unknown {
  return new Proxy(tx as Record<string, unknown>, {
    get(target, prop, receiver) {
      if (prop === 'linkInvitacion') {
        return countDelegate(target.linkInvitacion, (method) => {
          if (method === 'updateMany') counts.linkClaims += 1;
        });
      }
      if (prop === 'cartera') {
        return countDelegate(target.cartera, (method) => {
          if (method === 'upsert') counts.carteraUpserts += 1;
        });
      }
      if (prop === 'auditLog') {
        return countDelegate(target.auditLog, (method) => {
          if (method === 'create') counts.auditCreates += 1;
        });
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? (value as AnyFn).bind(target) : value;
    },
  });
}

/**
 * Returns a PrismaService-compatible client that counts how many transactions
 * and link-claim dispatches a single service call performs (proves the service
 * does not retry internally) while every query still hits real PostgreSQL.
 */
export function withCallCounts(prisma: PrismaService): {
  readonly client: PrismaService;
  readonly counts: PrismaCallCounts;
} {
  const counts: PrismaCallCounts = {
    transactions: 0,
    linkReads: 0,
    linkClaims: 0,
    carteraUpserts: 0,
    auditCreates: 0,
  };

  const client = new Proxy(prisma as unknown as Record<string, unknown>, {
    get(target, prop, receiver) {
      if (prop === '$transaction') {
        return (callback: (tx: unknown) => Promise<unknown>, ...rest: unknown[]) => {
          counts.transactions += 1;
          const run = (tx: unknown) => callback(wrapTransactionClient(tx, counts));
          return (target.$transaction as AnyFn).apply(target, [run, ...rest]);
        };
      }
      if (prop === 'linkInvitacion') {
        return countDelegate(
          target.linkInvitacion,
          (method) => {
            if (method === 'findUnique') counts.linkReads += 1;
          },
        );
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? (value as AnyFn).bind(target) : value;
    },
  });

  return { client: client as unknown as PrismaService, counts };
}

export class InducedTransactionFailure extends Error {
  constructor() {
    super('induced audit failure inside transaction');
    this.name = 'InducedTransactionFailure';
  }
}

/**
 * Returns a PrismaService-compatible client whose transaction-scoped
 * `auditLog.create` throws. The real transaction still runs on PostgreSQL, so
 * the failure exercises genuine rollback semantics.
 */
export function withInducedAuditFailure(prisma: PrismaService): PrismaService {
  const client = new Proxy(prisma as unknown as Record<string, unknown>, {
    get(target, prop, receiver) {
      if (prop === '$transaction') {
        return (callback: (tx: unknown) => Promise<unknown>, ...rest: unknown[]) => {
          const run = (tx: unknown) =>
            callback(
              new Proxy(tx as Record<string, unknown>, {
                get(txTarget, txProp, txReceiver) {
                  if (txProp === 'auditLog') {
                    return new Proxy({} as Record<string, unknown>, {
                      get(_t, method) {
                        if (method === 'create') {
                          return () => {
                            throw new InducedTransactionFailure();
                          };
                        }
                        return () => {
                          throw new InducedTransactionFailure();
                        };
                      },
                    });
                  }
                  const value = Reflect.get(txTarget, txProp, txReceiver);
                  return typeof value === 'function' ? (value as AnyFn).bind(txTarget) : value;
                },
              }),
            );
          return (target.$transaction as AnyFn).apply(target, [run, ...rest]);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? (value as AnyFn).bind(target) : value;
    },
  });

  return client as unknown as PrismaService;
}
