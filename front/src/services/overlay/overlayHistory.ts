import type { OverlayHistoryState } from "@/types/index";

// Bound a pathological edit session without losing what dirty checks and cropping need: the
// baseline is stored separately, and only the oldest intermediate steps are dropped.
const MAX_STATES = 50;

export class OverlayHistory {
  public readonly baseline: OverlayHistoryState;
  private readonly states: readonly OverlayHistoryState[];
  private readonly cursor: number;

  private constructor(
    baseline: OverlayHistoryState,
    states: readonly OverlayHistoryState[],
    cursor: number,
  ) {
    this.baseline = baseline;
    this.states = states;
    this.cursor = cursor;
  }

  public static baseline(state: OverlayHistoryState): OverlayHistory {
    return new OverlayHistory(state, [state], 0);
  }

  public get current(): OverlayHistoryState {
    return this.states[this.cursor] ?? this.baseline;
  }

  public get canUndo(): boolean {
    return this.cursor > 0;
  }

  public get canRedo(): boolean {
    return this.cursor < this.states.length - 1;
  }

  // The oldest retained edit survives even when it has no earlier undo target.
  public get edited(): boolean {
    return this.current !== this.baseline;
  }

  public get size(): number {
    return this.states.length;
  }

  public push(state: OverlayHistoryState): OverlayHistory {
    const states = [
      ...this.states.slice(Math.max(0, this.cursor + 2 - MAX_STATES), this.cursor + 1),
      state,
    ];
    return new OverlayHistory(this.baseline, states, states.length - 1);
  }

  public undo(): OverlayHistory | null {
    return this.canUndo ? new OverlayHistory(this.baseline, this.states, this.cursor - 1) : null;
  }

  public redo(): OverlayHistory | null {
    return this.canRedo ? new OverlayHistory(this.baseline, this.states, this.cursor + 1) : null;
  }
}
