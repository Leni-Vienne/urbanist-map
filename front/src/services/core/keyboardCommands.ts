// One document-level keydown owner. Commands decide whether they apply; the first that handles
// an event wins and the browser default is suppressed for it.
export type KeyboardCommand = (event: KeyboardEvent) => boolean;

const commands = new Set<KeyboardCommand>();

/** Register a command. Returns its removal function, for callers with a component lifecycle. */
export function registerKeyboardCommand(command: KeyboardCommand): () => void {
  commands.add(command);
  return () => {
    commands.delete(command);
  };
}

function handleKeyDown(event: KeyboardEvent): void {
  if (event.defaultPrevented) return;
  for (const command of commands) {
    if (command(event)) {
      event.preventDefault();
      return;
    }
  }
}

/** Install the single keydown listener. Call once at boot, before components mount. */
export function initializeKeyboardCommands(): void {
  globalThis.addEventListener("keydown", handleKeyDown, true);
}
