// The database, and the wall between companies.
//
//   dbFor(user.org.id)   what the app uses. Every read, change and delete is limited to that one
//                        company, and every new row is stamped with it. Code can't forget the filter.
//   allCompaniesDb       no limit. Only for the few places that run before we know the company
//                        (sign-in) and for scripts. ESLint refuses it anywhere else in src/.
//
// The company always comes from the signed-in person's own record, never from a form, a link or the chat.

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "@/generated/prisma/client";
import type { TransactionClient } from "@/generated/prisma/internal/prismaNamespace";

/** Types only, for the shape of a query with its linked rows. */
export type { Prisma } from "@/generated/prisma/client";

// Server-only. One Prisma client per process; in dev, reuse it across hot reloads.
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

function createClient() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set. Copy .env.example to .env.");
  return new PrismaClient({ adapter: new PrismaBetterSqlite3({ url }) });
}

export const allCompaniesDb = globalForPrisma.prisma ?? createClient();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = allCompaniesDb;

/** True when a write failed because a unique value is already taken (Prisma error P2002). */
export function isUniqueClash(err: unknown) {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "P2002";
}

/**
 * Reads a list that can be long together with its linked rows. The database refuses more than about 500 at
 * once, so this asks for them in pages. The query needs an `orderBy` that ends in something unique.
 */
export async function everyRow<T>(page: (part: { skip: number; take: number }) => Promise<T[]>): Promise<T[]> {
  const rows: T[] = [];
  const take = 400;
  for (;;) {
    const next = await page({ skip: rows.length, take });
    rows.push(...next);
    if (next.length < take) return rows;
  }
}

// ---------------------------------------------------------------- One company's database

declare const oneCompany: unique symbol;
type RawSql = "$queryRaw" | "$queryRawUnsafe" | "$executeRaw" | "$executeRawUnsafe";

/** One company's data, inside or outside a transaction. The mark means allCompaniesDb can't be passed by mistake. */
export type OrgTx = Omit<TransactionClient, RawSql | "$transaction"> & { readonly [oneCompany]: true };
export type OrgDb = OrgTx & { $transaction<R>(run: (tx: OrgTx) => Promise<R>, options?: { timeout?: number; maxWait?: number }): Promise<R> };

const clients = new Map<string, OrgDb>();

/** The database as one company sees it. */
export function dbFor(orgId: string): OrgDb {
  if (!orgId) throw new Error("dbFor needs a company.");
  let client = clients.get(orgId);
  if (!client) clients.set(orgId, (client = createOrgClient(orgId)));
  return client;
}

function createOrgClient(orgId: string) {
  const noRawSql = () => {
    throw new Error("Raw SQL isn't limited to one company, so it's turned off here.");
  };
  return allCompaniesDb.$extends({
    name: "one-company",
    query: {
      $queryRaw: noRawSql,
      $queryRawUnsafe: noRawSql,
      $executeRaw: noRawSql,
      $executeRawUnsafe: noRawSql,
      $allModels: {
        $allOperations: ({ model, operation, args, query }) => query(limitTo(orgId, model, operation, args as Args) as typeof args),
      },
    },
  }) as unknown as OrgDb;
}

type Row = Record<string, unknown>;
type Args = { where?: Row; data?: Row | Row[]; create?: Row; update?: Row } | undefined;

const READS = new Set(["findUnique", "findUniqueOrThrow", "findFirst", "findFirstOrThrow", "findMany", "count", "aggregate", "groupBy"]);
const CREATES = new Set(["create", "createMany", "createManyAndReturn"]);
const UPDATES = new Set(["update", "updateMany", "updateManyAndReturn"]);
const DELETES = new Set(["delete", "deleteMany"]);

/** Adds the company to one database call. Anything it doesn't recognise is refused, not let through. */
function limitTo(orgId: string, model: string, operation: string, args: Args) {
  // Sign-in codes belong to no company, so no company may see them.
  if (model === "LoginCode") throw new Error("Sign-in codes aren't part of a company's data.");
  if (model === "Organization") {
    // A company can read its own record. Creating, renaming or deleting companies isn't done from here.
    if (!READS.has(operation)) throw new Error(`Organization.${operation} isn't allowed here.`);
    if (args?.where?.id !== undefined && args.where.id !== orgId) throw wrongCompany(model);
    return { ...args, where: { ...args?.where, id: orgId } };
  }

  const where = () => {
    if (args?.where?.orgId !== undefined && args.where.orgId !== orgId) throw wrongCompany(model);
    return { ...args?.where, orgId };
  };
  const stamp = (row: Row) => {
    if (row.orgId !== undefined && row.orgId !== orgId) throw wrongCompany(model);
    return { ...plain(model, row), orgId };
  };
  const change = (row: Row) => {
    if (row.orgId !== undefined) throw new Error(`${model}: a row can't be moved to another company.`);
    return plain(model, row);
  };

  if (READS.has(operation) || DELETES.has(operation)) return { ...args, where: where() };
  if (CREATES.has(operation)) return { ...args, data: Array.isArray(args!.data) ? args!.data.map(stamp) : stamp(args!.data!) };
  if (UPDATES.has(operation)) return { ...args, where: where(), data: change(args!.data as Row) };
  if (operation === "upsert") return { ...args, where: where(), create: stamp(args!.create!), update: change(args!.update!) };
  throw new Error(`${model}.${operation} isn't allowed here.`);
}

const NUMBER_CHANGES = new Set(["set", "increment", "decrement", "multiply", "divide"]);

/**
 * Only plain values. A write nested inside another one (`reports: { connect: ... }`) reaches a second
 * table without passing through here, and could pull in another company's row.
 */
function plain(model: string, row: Row) {
  for (const [field, value] of Object.entries(row)) {
    if (value === null || typeof value !== "object" || value instanceof Date || value instanceof Uint8Array) continue;
    if (!Array.isArray(value) && Object.keys(value).every((k) => NUMBER_CHANGES.has(k))) continue;
    throw new Error(`${model}.${field}: nested writes aren't allowed. Write each table on its own.`);
  }
  return row;
}

const wrongCompany = (model: string) => new Error(`${model}: that belongs to another company.`);
