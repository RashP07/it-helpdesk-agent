import { z } from "zod";
import { defineTool } from "../types";
import { checksOf } from "@/lib/docs/parse";
import { FOUND, NOT_FOUND, searchDocs } from "@/lib/docs/search";

export const searchHelpDocs = defineTool({
  name: "search_docs",
  description:
    "Search the company's IT help articles (VPN, passwords, MFA, Wi-Fi, laptops, app access rules, printing, travel, phishing, joining/leaving). Use for any how-to or policy question. Returns the best matching sections with their article titles. `checks` is how many separate list points a section has: if they are things to try for the person's problem, go on with start_fix.",
  input: z.object({ query: z.string().min(3).max(300).describe("The question in plain words") }),
  async run({ query }, { user }) {
    const hits = await searchDocs(query, user);
    if (hits.length === 0) {
      return { outcome: "SUCCESS", message: NOT_FOUND, data: [] };
    }
    const titles = [...new Set(hits.map((h) => h.title))];
    return {
      outcome: "SUCCESS",
      message: `${FOUND}${titles.join("; ")}`,
      data: hits.map((h) => ({ article: h.title, section: h.section, text: h.content, ...(checksOf(h.content).length && { checks: checksOf(h.content).length }) })),
    };
  },
});
