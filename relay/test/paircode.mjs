// Random test pair codes in today's format (24 chars, no 0/O/1/I) — test only.
const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function generate() {
  const b = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(b, (x) => A[x & 31]).join("");
}
