import { dbFor } from "@/lib/db";

/** Most tests are about one company. isolation.test.ts is the one about two. */
export const ACME = "acme";
export const db = dbFor(ACME);
