/**
 * JWT token management for authentication.
 * 
 * Handles:
 * - Access token signing and verification (1 hour expiry)
 * - Refresh token signing and verification (7 day expiry)
 * - Token validation and payload extraction
 */

import jwt from "jsonwebtoken";

/** Standard JWT payload for both access and refresh tokens */
export type AuthTokenPayload = {
  sub: string;           // User ID (subject)
  username: string;      // Username for logging/debugging
  kind: "access" | "refresh"; // Token type
};

/**
 * Signs an access token with 1 hour expiry.
 * Used for API request authentication.
 * 
 * @param {object} payload - Token payload {sub, username}
 * @param {string} secret - Secret key for signing
 * @returns {string} Signed JWT token
 */
export function signAccessToken(payload: Omit<AuthTokenPayload, "kind">, secret: string): string {
  return jwt.sign({ ...payload, kind: "access" }, secret, { expiresIn: "1h" });
}

/**
 * Signs a refresh token with 7 day expiry.
 * Used to obtain new access tokens after expiry.
 * 
 * @param {object} payload - Token payload {sub, username}
 * @param {string} secret - Secret key for signing
 * @returns {string} Signed JWT token
 */
export function signRefreshToken(payload: Omit<AuthTokenPayload, "kind">, secret: string): string {
  return jwt.sign({ ...payload, kind: "refresh" }, secret, { expiresIn: "7d" });
}

/**
 * Verifies and decodes a JWT token.
 * 
 * @param {string} token - The JWT token to verify
 * @param {string} secret - Secret key for verification
 * @returns {AuthTokenPayload} Decoded token payload
 * @throws {Error} If token is invalid, expired, or has wrong secret
 */
export function verifyToken(token: string, secret: string): AuthTokenPayload {
  // Verify signature and expiry with secret key
  const decoded = jwt.verify(token, secret) as jwt.JwtPayload;

  // Ensure token kind is set correctly
  if (decoded.kind !== "access" && decoded.kind !== "refresh") {
    throw new Error("Invalid token kind");
  }

  // Extract and validate required fields
  return {
    sub: String(decoded.sub),
    username: String(decoded.username),
    kind: decoded.kind
  };
}