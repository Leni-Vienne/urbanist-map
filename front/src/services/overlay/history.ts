import { useOverlayStore } from "@/stores/overlayStore";
import { getRasterCorners, preview } from "@/services/overlay/mapLayers";
import { isTypingTarget } from "@/utils/keyboard";
import { registerKeyboardCommand } from "@/services/core/keyboardCommands";
import { useUiStore } from "@/stores/uiStore";

export function undo(): boolean {
  return applyHistoryAction("undo");
}

export function redo(): boolean {
  return applyHistoryAction("redo");
}

// Returns whether an edit was actually undone/redone. The keyboard dispatcher lets the next
// command run when this one did nothing, which is what keeps OSM polygon undo working.
function applyHistoryAction(action: "undo" | "redo"): boolean {
  const id = useUiStore().editingOverlayId;
  const overlayStore = useOverlayStore();
  if (
    !id ||
    overlayStore.getOverlayById(id)?.showApprovedPosition ||
    !getRasterCorners(id) ||
    preview.value?.id === id
  )
    return false;
  return overlayStore.stepHistory(id, action) !== null;
}

function handleKeyDown(event: KeyboardEvent): boolean {
  // Let the browser's native undo/redo win while typing in a field, otherwise the global
  // capture-phase handler would also revert the selected overlay's position.
  if (isTypingTarget(event.target)) return false;

  if (event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === "z") {
    return undo();
  }
  // Ctrl+Y (AZERTY) or Ctrl+Shift+Z (QWERTY)
  if (
    event.ctrlKey &&
    (event.key.toLowerCase() === "y" || (event.shiftKey && event.key.toLowerCase() === "z"))
  ) {
    return redo();
  }
  return false;
}

/** Document-level undo/redo shortcuts, registered with the keyboard dispatcher. */
export function registerOverlayHistoryShortcuts(): () => void {
  return registerKeyboardCommand(handleKeyDown);
}
