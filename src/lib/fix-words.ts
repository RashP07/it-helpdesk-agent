// What someone can say about a check, and how the buttons say it. Plain module: used by server and client components.

export const ANSWERS = ["FIXED", "NOT_FIXED", "CANT_DO", "SEND_TO_IT", "STOP"] as const;
export type Answer = (typeof ANSWERS)[number];

/** A button's words are also saved as the person's own message in the chat. */
export const BUTTON_WORDS: Record<Answer, string> = { FIXED: "That fixed it", NOT_FIXED: "Still not working", CANT_DO: "I can't do this one", SEND_TO_IT: "Send it to IT", STOP: "Stop here" };

/** The check they're on. `check` is one past the last when all of them are done. */
export type FixView = { check: number; of: number };
