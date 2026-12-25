/**
 * A single line in the bag (browser and server).
 * Two lines for the same piece with different options (e.g. stitched vs unstitched, or
 * different lehenga sizes) have different `optionsKey` / `lineKey` values so they never
 * overwrite each other.
 */
export type BagLine = {
  slug: string;
  qty: number;
  blouse?: "with" | "without";
  stitching?: boolean;
  size?: string;
  giftWrap: boolean;
};

export const MAX_LINE_QTY = 10;

/** Canonical key representing the chosen options of a bag line (stable across devices). */
export function optionsKey(line: Pick<BagLine, "blouse" | "stitching" | "size" | "giftWrap">): string {
  const parts: string[] = [];
  if (line.size) parts.push(`size=${line.size}`);
  else {
    const blouse = line.blouse ?? "with";
    parts.push(`blouse=${blouse}`);
    if (blouse === "with" && line.stitching) parts.push("stitch=1");
  }
  if (line.giftWrap) parts.push("gift=1");
  return parts.join("|");
}

/** Unique identity of a bag line across both slug and chosen options. */
export function lineKey(line: Pick<BagLine, "slug" | "blouse" | "stitching" | "size" | "giftWrap">): string {
  return `${line.slug}::${optionsKey(line)}`;
}
