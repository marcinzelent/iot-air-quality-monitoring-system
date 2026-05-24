/**
 * Authentication route handlers.
 * 
 * Handles:
 * - User login with username/password
 * - JWT token generation (access and refresh tokens)
 * - Token refresh for expired access tokens
 * 
 * Security:
 * - Passwords are hashed with bcrypt before comparison
 * - Tokens signed with configurable secrets
 * - Invalid credentials return generic 401 response (no username enumeration)
 */

import { z } from "zod";
import { env } from "cloudflare:workers";
import { type AppDatabaseLike } from "../lib/database";
import { signAccessToken, signRefreshToken, verifyToken } from "../lib/jwt";
import { verifyPassword } from "../lib/password";
import { jsonResponse, readJsonBody } from "../lib/http";

// Request validation schemas
const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1)
});

const refreshSchema = z.object({
  refreshToken: z.string().min(1)
});

/**
 * Handles user login with username and password.
 * 
 * Authenticates against database and returns JWT tokens.
 * 
 * @param {Request} request - HTTP request with JSON body {username, password}
 * @param {AppDatabaseLike} database - Database for user lookup
 * @returns {Promise<Response>} JSON with accessToken, refreshToken, expiresIn or 400/401 error
 */
export async function handleAuthLogin(request: Request, database: AppDatabaseLike): Promise<Response> {
  const parsedBody = await readJsonBody<unknown>(request);

  // If body parsing failed, return the error response
  if (!parsedBody.ok) {
    return parsedBody.response;
  }

  // Validate request body has required fields
  const parsed = loginSchema.safeParse(parsedBody.body);

  if (!parsed.success) {
    return jsonResponse({ message: "Missing fields" }, { status: 400 });
  }

  // Look up user in database
  const user = await database.findUserByUsername(parsed.data.username);

  // Use generic error message to prevent username enumeration attacks
  if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
    return jsonResponse({ message: "Invalid credentials" }, { status: 401 });
  }

  // Generate tokens with user info
  const accessToken = signAccessToken({ sub: user.userId, username: user.username }, env.JWT_SECRET);
  const refreshToken = signRefreshToken({ sub: user.userId, username: user.username }, env.JWT_REFRESH_SECRET);

  return jsonResponse({
    accessToken,
    refreshToken,
    expiresIn: 3600
  });
}

/**
 * Handles JWT token refresh.
 * 
 * Validates existing refresh token and issues new access token.
 * 
 * @param {Request} request - HTTP request with JSON body {refreshToken}
 * @returns {Promise<Response>} JSON with new accessToken and expiresIn or 400/401 error
 */
export async function handleAuthRefresh(request: Request): Promise<Response> {
  const parsedBody = await readJsonBody<unknown>(request);

  // If body parsing failed, return the error response
  if (!parsedBody.ok) {
    return parsedBody.response;
  }

  // Validate refresh token is present
  const parsed = refreshSchema.safeParse(parsedBody.body);

  if (!parsed.success) {
    return jsonResponse({ message: "Missing refresh token" }, { status: 400 });
  }

  try {
    // Verify and decode refresh token
    const token = verifyToken(parsed.data.refreshToken, env.JWT_REFRESH_SECRET);

    // Ensure token is a refresh token (not access token)
    if (token.kind !== "refresh") {
      return jsonResponse({ message: "Invalid refresh token" }, { status: 401 });
    }

    // Issue new access token using user info from refresh token
    const accessToken = signAccessToken({ sub: token.sub, username: token.username }, env.JWT_SECRET);

    return jsonResponse({
      accessToken,
      expiresIn: 3600
    });
  } catch {
    // Token verification failed (invalid signature, expired, etc.)
    return jsonResponse({ message: "Invalid or expired refresh token" }, { status: 401 });
  }
}