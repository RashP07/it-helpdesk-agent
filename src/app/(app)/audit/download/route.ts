import { auditFile, readFilters } from "@/lib/audit-view";
import { getCurrentUser } from "@/lib/auth/current-user";
import { canOpenPage } from "@/lib/permissions";

/** The audit log as a file, with the same filters as the page. */
export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Please sign in first.", { status: 401 });
  if (!canOpenPage(user, "audit")) return new Response("Only IT admins and company admins can download the audit log.", { status: 403 });
  // Another website can't start a download in someone's name.
  if (request.headers.get("sec-fetch-site") === "cross-site") return new Response("Open the Audit log page and download it there.", { status: 403 });

  const file = await auditFile(user, readFilters(Object.fromEntries(new URL(request.url).searchParams)));
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await file.lines.next();
        if (done) controller.close();
        else controller.enqueue(encoder.encode(value));
      } catch (err) {
        // The browser then says the download failed, so nobody hands over half a log.
        console.error("[audit] download stopped:", err instanceof Error ? err.message : err);
        controller.error(err);
      }
    },
    async cancel() { await file.lines.return(undefined); },
  });
  return new Response(body, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${file.name}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
