import type { PendingChangeRequest, PendingChangeRequestWire } from "@/types/index";
import { overlayChangeFieldSchema } from "@shared/validation/schemas";

export function changeRequestsFromWire(rows: PendingChangeRequestWire[]): PendingChangeRequest[] {
  const requests: PendingChangeRequest[] = [];
  for (const data of rows) {
    const { entityType } = data;
    if (entityType !== "overlay") continue;
    const field = overlayChangeFieldSchema.safeParse(data.fieldName);
    if (field.success) requests.push({ ...data, entityType, fieldName: field.data });
  }
  return requests;
}

export function groupImageRequests(requests: PendingChangeRequest[]) {
  const groups = new Map<string, PendingChangeRequest[]>();
  for (const request of requests) {
    const group = groups.get(request.entityId);
    if (group) group.push(request);
    else groups.set(request.entityId, [request]);
  }
  return groups;
}
