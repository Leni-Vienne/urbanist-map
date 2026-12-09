import type { OsmDraftVertex } from "@shared/osmEditor";

export type OsmPolygonGeometry = { vertices: OsmDraftVertex[]; closed: boolean };

type Edit =
  | { type: "place"; vertex: OsmDraftVertex }
  | { type: "move"; index: number; before: OsmDraftVertex; after: OsmDraftVertex }
  | { type: "finish" }
  | { type: "clear"; vertices: OsmDraftVertex[] };

export class OsmPolygonDraft {
  public current: OsmPolygonGeometry;
  private readonly past: Edit[] = [];
  private readonly future: Edit[] = [];

  public constructor(geometry?: OsmPolygonGeometry) {
    this.current = geometry ?? { vertices: [], closed: false };
  }

  private apply(edit: Edit, undo: boolean): void {
    const { vertices, closed } = this.current;
    switch (edit.type) {
      case "place":
        this.current = {
          vertices: undo ? vertices.slice(0, -1) : [...vertices, edit.vertex],
          closed,
        };
        break;
      case "move":
        this.current = {
          vertices: vertices.with(edit.index, undo ? edit.before : edit.after),
          closed,
        };
        break;
      case "finish":
        this.current = { vertices, closed: !undo };
        break;
      case "clear":
        this.current = { vertices: undo ? edit.vertices : [], closed };
        break;
    }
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
    this.commit({ type: "place", vertex });
  }

  public finish(): void {
    const { vertices, closed } = this.current;
    if (!closed && vertices.length >= 3) this.commit({ type: "finish" });
  }

  public cancel(): void {
    const { vertices, closed } = this.current;
    if (!closed && vertices.length > 0) this.commit({ type: "clear", vertices });
  }

  public move(index: number, vertex: OsmDraftVertex): void {
    const before = this.current.vertices[index];
    if (this.current.closed && before) this.commit({ type: "move", index, before, after: vertex });
  }

  public step(direction: -1 | 1): boolean {
    const undo = direction === -1;
    const next = (undo ? this.past : this.future).pop();
    if (!next) return false;
    (undo ? this.future : this.past).push(next);
    this.apply(next, undo);
    return true;
  }
}
