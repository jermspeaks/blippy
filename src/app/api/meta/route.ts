import { db } from "@/db";
import { blipGroups, spaces } from "@/db/schema";
import { isAuthorizedRequest, noStoreHeaders, unauthorizedResponse } from "@/lib/api-auth";

/** Lets an agent pick valid space/group names before importing. */
export async function GET(request: Request) {
  if (!isAuthorizedRequest(request)) return unauthorizedResponse();

  const [allSpaces, groups] = await Promise.all([
    db
      .select({ id: spaces.id, name: spaces.name, kind: spaces.kind })
      .from(spaces)
      .orderBy(spaces.name),
    db
      .select({ id: blipGroups.id, label: blipGroups.label, spaceId: blipGroups.spaceId })
      .from(blipGroups)
      .orderBy(blipGroups.label),
  ]);

  return Response.json({ spaces: allSpaces, groups }, { headers: noStoreHeaders() });
}
