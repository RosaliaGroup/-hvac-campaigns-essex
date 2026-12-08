/**
 * Obviously fake phone numbers typed into lead forms (owner, Dec 8 2026: Facebook
 * leads like 212-555-1212 burn our texts and calls and get carrier-filtered).
 * Conservative on purpose: only patterns that can't be a real US customer's number.
 */
export function isLikelyFakePhone(raw: string | null | undefined): boolean {
  if (!raw) return false;
  let d = raw.replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  if (d.length !== 10) return true; // not a US number at all
  const area = d.slice(0, 3);
  const exchange = d.slice(3, 6);
  if (/^[01]/.test(area) || /^[01]/.test(exchange)) return true; // invalid NANP
  if (exchange === "555") return true; // 555-01xx fictional, 555-1212 directory
  if (area === "555") return true;
  if (/^(\d)\1{9}$/.test(d)) return true; // 2222222222
  if (d === "1234567890" || d === "9876543210" || d === "2345678901") return true;
  if (/^\d{3}(\d)\1{6}$/.test(d)) return true; // 973-000-0000 style (1111111 / 0000000 lines)
  return false;
}
