import { useContributionStore } from "@/stores/contributionStore";
import { trpc } from "@/client";
import { useAuthStore } from "@/stores/authStore";

export async function rejectChangeRequests(changeRequestIds: string[]): Promise<boolean> {
  const session = useAuthStore().currentSession();
  try {
    await trpc.changes.rejectChangeRequests.mutate({ changeRequestIds });

    if (session.isCurrent()) {
      const contributions = useContributionStore();
      const hasAffectedContribution = contributions.entries.some((image) =>
        contributions
          .getOwnRequestsForImage(image.id)
          ?.some((request) => changeRequestIds.includes(request.id)),
      );
      contributions.removeOwnRequests(changeRequestIds);
      if (hasAffectedContribution) await contributions.refresh();
    }

    return true;
  } catch (error) {
    console.error("Failed to reject change requests:", error);
    return false;
  }
}

export async function deleteChangeRequest(changeRequestId: string): Promise<boolean> {
  const store = useContributionStore();
  const session = useAuthStore().currentSession();

  try {
    await trpc.changes.deleteChangeRequest.mutate({ id: changeRequestId });
    if (!session.isCurrent()) return true;

    store.removeOwnRequests([changeRequestId]);

    await store.refresh();

    return true;
  } catch (error) {
    console.error("Failed to delete change request:", error);
    return false;
  }
}
