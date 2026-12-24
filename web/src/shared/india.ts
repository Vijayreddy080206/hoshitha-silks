/** States and union territories, for the address form. */
export const INDIAN_STATES = [
  "Andaman and Nicobar Islands",
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chandigarh",
  "Chhattisgarh",
  "Dadra and Nagar Haveli and Daman and Diu",
  "Delhi",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jammu and Kashmir",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Ladakh",
  "Lakshadweep",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Puducherry",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
] as const;

/** The first digit of an Indian PIN code names its region — enough to catch an obvious mistype. */
export const isPincode = (s: string) => /^[1-9][0-9]{5}$/.test(s);

/** Postal zone estimates for honest PIN code feedback (not a live courier API check). */
const PIN_ZONES: Record<string, string> = {
  "1": "Delhi / North India",
  "2": "Uttar Pradesh / Uttarakhand",
  "3": "Rajasthan / Gujarat",
  "4": "Maharashtra / Goa / MP",
  "5": "Andhra Pradesh / Telangana / Karnataka",
  "6": "Tamil Nadu / Kerala / Puducherry",
  "7": "East & North-East India",
  "8": "Bihar / Jharkhand",
  "9": "Army Postal Service",
};

export function describePincodeServiceability(pin: string): { valid: boolean; message: string } {
  if (pin.length < 6) return { valid: false, message: "" };
  if (!isPincode(pin)) {
    return { valid: false, message: "Enter a valid 6-digit Indian PIN code (cannot start with 0)." };
  }
  const zone = PIN_ZONES[pin[0]];
  if (pin[0] === "9") {
    return { valid: false, message: "APS PIN codes — please confirm delivery with us on WhatsApp." };
  }
  return {
    valid: true,
    message: `Estimated ${zone ? `(${zone}) ` : ""}4–7 days · exact courier availability confirmed at call`,
  };
}

/** Blouse measurements, in inches, in the order a tailor takes them. */
export const MEASURES = [
  { key: "bust", label: "Bust", hint: "Around the fullest part" },
  { key: "underBust", label: "Under bust", hint: "Just below the bust" },
  { key: "waist", label: "Waist", hint: "Around the natural waist" },
  { key: "shoulder", label: "Shoulder", hint: "Shoulder point to shoulder point" },
  { key: "blouseLength", label: "Blouse length", hint: "Shoulder to the hem you like" },
  { key: "sleeveLength", label: "Sleeve length", hint: "Shoulder to the sleeve end" },
  { key: "armhole", label: "Armhole", hint: "Around the armhole" },
  { key: "frontNeck", label: "Front neck depth", hint: "Shoulder line to the neckline" },
  { key: "backNeck", label: "Back neck depth", hint: "Shoulder line to the back neckline" },
] as const;
export type MeasureKey = (typeof MEASURES)[number]["key"];
