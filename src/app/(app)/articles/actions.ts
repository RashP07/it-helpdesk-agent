"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth/current-user";
import { deleteArticle, saveArticle } from "@/lib/docs/articles";
import { STEP_IDS, skipStep } from "@/lib/setup";

const SIGNED_OUT = { ok: false, message: "Your session ended. Please sign in again." };
const BAD = { ok: false, message: "Some fields couldn't be read. Refresh and try again." };
const id = z.string().min(1).max(64);
const Article = z.object({ id: id.nullable(), title: z.string().max(300), body: z.string().max(60_000), roles: z.enum(["all", "MANAGER,IT_ADMIN", "IT_ADMIN"]), seen: z.string().max(40).nullable() });
const Skip = z.object({ step: z.enum(STEP_IDS), skip: z.boolean() });

export async function saveOneArticle(input: z.infer<typeof Article>) {
  const user = await getCurrentUser();
  if (!user) return SIGNED_OUT;
  const p = Article.safeParse(input);
  if (!p.success) return BAD;
  const r = await saveArticle(user, p.data);
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

export async function deleteOneArticle(articleId: string) {
  const user = await getCurrentUser();
  if (!user) return SIGNED_OUT;
  const p = id.safeParse(articleId);
  if (!p.success) return BAD;
  const r = await deleteArticle(user, p.data);
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

export async function skipOneStep(input: z.infer<typeof Skip>) {
  const user = await getCurrentUser();
  if (!user) return SIGNED_OUT;
  const p = Skip.safeParse(input);
  if (!p.success) return BAD;
  const r = await skipStep(user, p.data);
  if (r.ok) revalidatePath("/home");
  return r;
}
