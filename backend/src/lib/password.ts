/**
 * Password hashing and verification using PBKDF2.
 * 
 * Security approach:
 * - PBKDF2 with SHA-512 digest for key derivation
 * - 100,000 iterations (sufficient for password hashing)
 * - Random 16-byte salt per password
 * - Timing-safe comparison to prevent timing attacks
 */

import crypto from "crypto";

// PBKDF2 configuration
const ITERATIONS = 100000;  // Number of HMAC iterations
const KEY_LENGTH = 64;      // Output key length in bytes
const DIGEST = "sha512";    // Hash algorithm

/**
 * Hashes a plaintext password with a random salt.
 * 
 * Returns format: salt:derivedKey (both hex-encoded)
 * 
 * @param {string} password - Plaintext password to hash
 * @returns {string} Hashed password with salt (format: hex:hex)
 */
export function hashPassword(password: string): string {
  // Generate random salt for this password
  const salt = crypto.randomBytes(16).toString("hex");
  // Derive key using PBKDF2
  const derivedKey = crypto.pbkdf2Sync(password, salt, ITERATIONS, KEY_LENGTH, DIGEST).toString("hex");
  // Return salt and hash together for storage
  return `${salt}:${derivedKey}`;
}

/**
 * Verifies a plaintext password against a stored hash.
 * Uses timing-safe comparison to prevent timing attacks.
 * 
 * @param {string} password - Plaintext password to verify
 * @param {string} storedHash - Stored hash in format salt:hash
 * @returns {boolean} True if password matches, false otherwise
 */
export function verifyPassword(password: string, storedHash: string): boolean {
  // Validate stored hash format
  if (typeof storedHash !== "string" || !storedHash.includes(":")) return false;

  // Split salt and hash components
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;

  const [salt, hash] = parts;

  // Verify both components are present
  if (!salt || !hash) return false;

  try {
    // Derive key from provided password using stored salt
    const derivedKey = crypto.pbkdf2Sync(password, salt, ITERATIONS, KEY_LENGTH, DIGEST).toString("hex");
    // Convert both to buffers for comparison
    const hashBuf = Buffer.from(hash, "hex");
    const derivedBuf = Buffer.from(derivedKey, "hex");

    // Early exit if lengths don't match (prevents further processing)
    if (hashBuf.length !== derivedBuf.length) return false;

    // Timing-safe comparison prevents timing attacks from revealing password info
    return crypto.timingSafeEqual(hashBuf, derivedBuf);
  } catch (err) {
    // Return false on any error (invalid hex, comparison failure, etc.)
    return false;
  }
}