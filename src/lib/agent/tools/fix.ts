import { z } from "zod";
import { FOUND } from "@/lib/docs/search";
import { TICKET_CATEGORIES } from "@/lib/domain";
import { ANSWERS } from "@/lib/fix-words";
import { answerFix, startFix } from "@/lib/fixes";
import { defineTool } from "../types";

export const startFixTool = defineTool({
  name: "start_fix",
  changes: true,
  description:
    "Something of the person's isn't working, and search_docs found a section for that problem with `checks`: go through them with the person, one at a time. The app shows each check and asks if it helped. Only when the checks are things to try for this exact problem: not for rules, how-to steps, lost or stolen devices, anything about security, physical damage, or when they only want a ticket.",
  input: z.object({
    article: z.string().min(1).max(200).describe("The article's title, exactly as search_docs gave it"),
    section: z.string().min(1).max(200).describe("The section, exactly as search_docs gave it"),
    problem: z.string().min(3).max(120).describe("The problem in one plain line, in their words. Becomes the ticket's title if it goes to IT."),
    details: z.string().max(1000).optional().describe("Anything else they said that IT would want: the error message, where they are, what they already tried. Only what they told you."),
    category: z.enum(TICKET_CATEGORIES),
    cant_work: z.boolean().optional().describe("True only if they said they can't work at all because of it."),
  }),
  async run({ cant_work, ...p }, { user, by }) {
    const r = await startFix(user, by?.conversationId, { ...p, cantWork: cant_work });
    if (!r) return { outcome: "ERROR", message: "That section has no checks to go through. Answer from what search_docs returned instead." };
    return { outcome: "SUCCESS", message: `${FOUND}${r.title}`, show: r.show };
  },
});

export const answerFixStep = defineTool({
  name: "answer_fix_step",
  changes: true,
  description:
    "Only while a guided fix is under way: save what came of the check the person was shown, and get the next one. FIXED: it works now. NOT_FIXED: they did it and it didn't help. CANT_DO: they can't or don't want to do that one. SEND_TO_IT: they want IT to take over; this opens the ticket with everything they tried, so don't call create_ticket too. STOP: they want to leave it. Don't guess: if it isn't clear whether it helped, ask.",
  input: z.object({ check: z.number().int().min(1).max(50).describe("The number of the check they're answering"), answer: z.enum(ANSWERS) }),
  async run({ check, answer }, { user, by }) {
    const r = await answerFix(user, by?.conversationId, check, answer, { model: by?.model, promptVersion: by?.promptVersion });
    return { outcome: r.ok ? "SUCCESS" : "ERROR", message: r.message, ...(r.show && { show: r.show }) };
  },
});
