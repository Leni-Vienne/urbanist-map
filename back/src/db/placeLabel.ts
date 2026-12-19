import { z } from "zod";

const labelName = z.string().trim().min(1).max(200);
export const placeLabel = z.object({
  name: labelName,
  nameEn: labelName.optional(),
  lng: z.number().min(-180).max(180),
  lat: z.number().min(-90).max(90),
});

type Candidate = { slug: string; name: string; nameEn: string | null };
const collator = new Intl.Collator("en", { sensitivity: "base", ignorePunctuation: true });

export function matchPlaceLabel(
  label: z.infer<typeof placeLabel>,
  covering: Candidate[],
): string | null {
  const matches = (name: string) =>
    collator.compare(name, label.name) === 0 ||
    (label.nameEn !== undefined && collator.compare(name, label.nameEn) === 0);
  const exact = covering.filter(
    (city) => matches(city.name) || (city.nameEn !== null && matches(city.nameEn)),
  );

  // London lies inside both Westminster and Greater London. Containment alone picks unrelated cities.
  const candidates =
    exact.length > 0
      ? exact
      : covering.filter((city) =>
          matches(
            (city.nameEn ?? city.name)
              .replace(/^(?:Greater |City of |London Borough of )/i, "")
              .replace(/ (?:Municipality|City District|City)$/i, ""),
          ),
        );
  return candidates.length > 1 ? null : (candidates[0]?.slug ?? null);
}
