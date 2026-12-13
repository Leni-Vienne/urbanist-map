import type { OsmDraftVertex } from "@shared/osmEditor";

export type OsmPolygonGeometry = { vertices: OsmDraftVertex[]; closed: boolean };

type Edit = "close" | { index: number; before: OsmDraftVertex[]; after: OsmDraftVertex[] };

export class OsmPolygonDraft {
  public current: OsmPolygonGeometry;
  private readonly past: Edit[] = [];
  private readonly future: Edit[] = [];

  public constructor(geometry?: OsmPolygonGeometry) {
    this.current = geometry ?? { vertices: [], closed: false };
  }

  private apply(edit: Edit, undo: boolean): void {
    const { vertices, closed } = this.current;
    if (edit === "close") {
      this.current = { vertices, closed: !undo };
      return;
    }
    const { index, before, after } = edit;
    const next = [...vertices];
    if (undo) next.splice(index, after.length, ...before);
    else next.splice(index, before.length, ...after);
    this.current = { vertices: next, closed };
  }

  private commit(edit: Edit): void {
    this.past.push(edit);
    this.future.length = 0;
    this.apply(edit, false);
  }

  public place(vertex: OsmDraftVertex): void {
    const { vertices, closed } = this.current;
    if (
      closed ||
      vertices.length >= 1999 ||
      vertices.some(
        ({ position }) => position[0] === vertex.position[0] && position[1] === vertex.position[1],
      )
    )
      return;
    this.commit({ index: vertices.length, before: [], after: [vertex] });
  }

  public finish(): void {
    const { vertices, closed } = this.current;
    if (!closed && vertices.length >= 3) this.commit("close");
  }

  public cancel(): void {
    const { vertices, closed } = this.current;
    if (!closed && vertices.length > 0) this.commit({ index: 0, before: vertices, after: [] });
  }

  public move(index: number, vertex: OsmDraftVertex): void {
    const before = this.current.vertices[index];
    if (this.current.closed && before) this.commit({ index, before: [before], after: [vertex] });
  }

  public step(direction: -1 | 1): boolean {
    const undo = direction === -1;
    const next = (undo ? this.past : this.future).pop();
    if (next === undefined) return false;
    (undo ? this.future : this.past).push(next);
    this.apply(next, undo);
    return true;
  }
}
