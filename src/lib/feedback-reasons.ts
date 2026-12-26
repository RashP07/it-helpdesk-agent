// What went wrong, as the person picks it. Used by the browser too.

export const ANSWER_REASONS = {
  WRONG: "It's wrong or out of date",
  NOT_ANSWERED: "It didn't answer my question",
  UNCLEAR: "I couldn't follow it",
  OTHER: "Something else",
} as const;
export const TICKET_REASONS = {
  NOT_FIXED: "It still doesn't work",
  TOO_SLOW: "It took too long",
  NOT_EXPLAINED: "I don't know what was done",
  OTHER: "Something else",
} as const;
export type About = "ANSWER" | "TICKET";
export const REASONS: Record<About, Record<string, string>> = { ANSWER: ANSWER_REASONS, TICKET: TICKET_REASONS };
export const MAX_COMMENT = 500;
