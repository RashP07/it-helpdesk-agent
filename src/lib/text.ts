// Cleaning text that people type or upload, before it's stored or read by the model.

/** One line, no control or invisible characters (they can hide instructions), at most `max` long. For names, titles and other labels. */
export function label(text: string, max = 100) {
  // Two invisible characters stay: some languages need them to join letters correctly.
  return text.normalize("NFC").replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").replace(/(?![\u200c\u200d])\p{Cf}/gu, "").trim().slice(0, max).trim();
}

/** Longer text: keeps its lines, loses the invisible characters. */
export function lines(text: string) {
  return text.normalize("NFC").replace(/\r\n?/g, "\n").replace(/(?![\u200c\u200d])\p{Cf}|(?![\n\t])\p{Cc}/gu, "").trim();
}

/** For comparing what two people typed: "  Human  Resources" and "human resources" are the same. */
export const same = (text: string) => label(text, 200).normalize("NFKC").toLowerCase();

export const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
