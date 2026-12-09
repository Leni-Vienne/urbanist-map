import { navigateToOverlay } from "@/services/overlay/navigation";

import { t } from "@/locales";
import { toastError } from "@/services/core/toast";

export async function handleOverlayClickNavigation(overlay: { id: string }): Promise<boolean> {
  try {
    return await navigateToOverlay(overlay.id);
  } catch (error) {
    console.error("Failed to navigate to overlay:", error);
    toastError(t("overlay.navigationFailed"), error instanceof Error ? error.message : undefined);
    return false;
  }
}
