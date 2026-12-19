import {
  localizedBoundaryName,
  type BoundaryLevels,
  type BoundaryPathEntry,
} from "@shared/types/boundary";
import { boundaryLocationParts } from "./locationDisplay";

type SearchBoundary = BoundaryPathEntry & BoundaryLevels & { countryCode: string | null };

export function boundarySuggestion<T extends SearchBoundary>(boundary: T, locale: string) {
  const primary = localizedBoundaryName(boundary, locale) ?? boundary.name;
  const parents = boundaryLocationParts(boundary, locale).filter((name) => name !== primary);
  if (!boundary.country && boundary.countryCode) parents.push(boundary.countryCode);
  return {
    boundary,
    primary,
    secondary: parents.join(", "),
    displayName: [primary, ...parents].join(", "),
  };
}
