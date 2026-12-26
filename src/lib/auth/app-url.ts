/**
 * This app's own address: where Google and Microsoft send people back to, and what links in emails start with.
 * A live app must say what it is (APP_URL); only in development is it taken from the request.
 */
export function appUrl(host: string | null) {
  const set = process.env.APP_URL?.replace(/\/+$/, "");
  if (set) return set;
  if (process.env.NODE_ENV === "production") throw new Error("Set APP_URL in .env to this app's address, e.g. https://help.example.com");
  return `http://${host ?? "localhost:3000"}`;
}
