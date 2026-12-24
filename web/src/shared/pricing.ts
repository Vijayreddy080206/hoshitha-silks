/**
 * The shop's price rules, in one place for the bag, the checkout and the server.
 * The server always recomputes totals from the database — what the browser shows is a preview.
 */
export const SHIPPING = { flat: 250, freeAbove: 4000 } as const;
export const STITCHING_PRICE = 900;
export const GIFT_WRAP_PRICE = 149;

export type LineChoice = { stitching?: boolean; giftWrap?: boolean };

/** ₹ added to one piece by its options */
export const lineExtras = (o: LineChoice) => (o.stitching ? STITCHING_PRICE : 0) + (o.giftWrap ? GIFT_WRAP_PRICE : 0);

/** ₹ shipping for an Indian order worth `subtotal` rupees */
export const shippingFor = (subtotal: number) => (subtotal <= 0 || subtotal >= SHIPPING.freeAbove ? 0 : SHIPPING.flat);

/** Shipping estimate for domestic (India) vs international zones (duties paid by recipient). */
export type ShippingZone = "IN" | "INTL_ASIA" | "INTL_ROW";
export const INTERNATIONAL_SHIPPING_INR: Record<Exclude<ShippingZone, "IN">, number> = {
  INTL_ASIA: 1800,
  INTL_ROW: 3200,
};
export function shippingForZone(subtotal: number, zone: ShippingZone = "IN"): number {
  if (subtotal <= 0) return 0;
  if (zone === "IN") return shippingFor(subtotal);
  return INTERNATIONAL_SHIPPING_INR[zone];
}

export const paise = (rupees: number) => Math.round(rupees * 100);
export const rupees = (p: number) => p / 100;
