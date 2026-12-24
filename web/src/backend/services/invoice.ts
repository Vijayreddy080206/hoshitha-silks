import "server-only";

/**
 * GST tax invoice breakdown helper for Indian boutique orders (prices are GST-inclusive).
 * Standard Indian HSN reference (verify exact rates with your chartered accountant before launch):
 *  - Silk sarees (HSN 5007): 5% GST
 *  - Tailoring / blouse stitching (SAC 9988): 5% GST
 *  - Apparel / lehengas (HSN 6204): 5% up to ₹1,000, 12% above ₹1,000
 */
export type InvoiceLine = {
  name: string;
  qty: number;
  hsnSac: string;
  gstRatePercent: number;
  grossPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
};

export function splitGstInclusive(grossPaise: number, gstRatePercent: number, interState: boolean) {
  const taxablePaise = Math.round((grossPaise * 100) / (100 + gstRatePercent));
  const taxPaise = grossPaise - taxablePaise;
  if (interState) {
    return { taxablePaise, cgstPaise: 0, sgstPaise: 0, igstPaise: taxPaise };
  }
  const cgstPaise = Math.floor(taxPaise / 2);
  const sgstPaise = taxPaise - cgstPaise;
  return { taxablePaise, cgstPaise, sgstPaise, igstPaise: 0 };
}

export function buildGstInvoice(params: {
  orderNumber: string;
  sellerState: string;
  buyerState: string;
  issuedAt: Date;
  items: { name: string; category: "silk" | "daily" | "lehenga"; unitPricePaise: number; extrasPaise: number; qty: number }[];
  shippingPaise: number;
}) {
  const interState = params.sellerState.trim().toLowerCase() !== params.buyerState.trim().toLowerCase();
  const lines: InvoiceLine[] = params.items.map((item) => {
    const grossPaise = (item.unitPricePaise + item.extrasPaise) * item.qty;
    const isLehengaHigh = item.category === "lehenga" && item.unitPricePaise > 100_000;
    const gstRatePercent = isLehengaHigh ? 12 : 5;
    const hsnSac = item.category === "lehenga" ? "6204" : "5007";
    const split = splitGstInclusive(grossPaise, gstRatePercent, interState);
    return { name: item.name, qty: item.qty, hsnSac, gstRatePercent, grossPaise, ...split };
  });

  if (params.shippingPaise > 0) {
    const split = splitGstInclusive(params.shippingPaise, 18, interState);
    lines.push({ name: "Shipping & packaging", qty: 1, hsnSac: "9968", gstRatePercent: 18, grossPaise: params.shippingPaise, ...split });
  }

  return {
    invoiceNumber: `INV-${params.orderNumber}`,
    orderNumber: params.orderNumber,
    issuedAt: params.issuedAt.toISOString(),
    interState,
    currency: "INR" as const,
    sellerGstin: process.env.SELLER_GSTIN ?? null,
    lines,
    totalGrossPaise: lines.reduce((s, l) => s + l.grossPaise, 0),
    totalTaxablePaise: lines.reduce((s, l) => s + l.taxablePaise, 0),
    totalCgstPaise: lines.reduce((s, l) => s + l.cgstPaise, 0),
    totalSgstPaise: lines.reduce((s, l) => s + l.sgstPaise, 0),
    totalIgstPaise: lines.reduce((s, l) => s + l.igstPaise, 0),
  };
}
