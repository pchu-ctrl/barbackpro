// The master code: 26 characters from the RFC 4648 base-32 alphabet = 130 random bits.
// Same rules as the iPhone and Android apps and the server's normalize_code.
export const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const CODE_LENGTH = 26;

export function generateCode() {
  const bytes = new Uint8Array(CODE_LENGTH);
  crypto.getRandomValues(bytes);
  // 256 is a multiple of 32, so the low 5 bits keep every symbol equally likely.
  return Array.from(bytes, (b) => ALPHABET[b & 31]).join('');
}

/** Upper-case, keep letters and digits, and read 0 as O and 1 as I. */
export function normalizeCode(raw) {
  return String(raw ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/0/g, 'O')
    .replace(/1/g, 'I');
}

export function isWellFormed(raw) {
  const n = normalizeCode(raw);
  return n.length === CODE_LENGTH && [...n].every((c) => ALPHABET.includes(c));
}

/** Groups of four for display: ABCD-EFGH-…-YZ */
export function formatCode(raw) {
  return (normalizeCode(raw).match(/.{1,4}/g) ?? []).join('-');
}
