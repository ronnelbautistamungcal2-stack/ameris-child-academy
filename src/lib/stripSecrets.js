// Fields that must never reach the browser, wherever a user (or a kiosk
// credential) rides along in an API response: bcrypt hashes and kiosk PIN
// material. Some routes include whole user rows (include: { teacher: true });
// run their output through this before sending it.
const SECRET_KEYS = new Set(["password", "passwordHash", "pinLookup", "pinCipher", "registrationLookup"]);

function isPlainObject(value) {
  if (!value || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** A copy of `value` with every secret key removed, at any depth. */
export function stripSecrets(value) {
  if (Array.isArray(value)) return value.map(stripSecrets);
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const [key, inner] of Object.entries(value)) {
    if (!SECRET_KEYS.has(key)) out[key] = stripSecrets(inner);
  }
  return out;
}
