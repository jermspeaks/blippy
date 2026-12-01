import { isAuthorizedRequest, noStoreHeaders, unauthorizedResponse } from "@/lib/api-auth";
import { importItems } from "@/lib/import-service";
import { importBatchSchema } from "@/lib/validations";

const MAX_BODY_BYTES = 1_000_000;

/** Authenticated, LLM-free ingestion for external agent harnesses. */
export async function POST(request: Request) {
  if (!isAuthorizedRequest(request)) return unauthorizedResponse();

  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
    return Response.json(
      { error: "Payload too large (max 1 MB)" },
      { status: 413, headers: noStoreHeaders() }
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400, headers: noStoreHeaders() });
  }

  const parsed = importBatchSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      {
        error: "Invalid payload",
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
      { status: 400, headers: noStoreHeaders() }
    );
  }

  try {
    const result = await importItems(parsed.data.items, parsed.data.options);
    return Response.json(result, { headers: noStoreHeaders() });
  } catch (err) {
    console.error("Import failed", err);
    return Response.json(
      { error: "Import failed" },
      { status: 500, headers: noStoreHeaders() }
    );
  }
}
