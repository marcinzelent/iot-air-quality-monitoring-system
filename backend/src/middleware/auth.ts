/**
 * JWT authentication middleware.
 * 
 * Verifies Bearer token in Authorization header and validates JWT.
 * Falls back to manual JWT verification if Hono JWT middleware fails.
 * Extracts user info and stores in request context.
 * 
 * Requires:
 * - Authorization: Bearer <token> header
 * - Valid access token (not refresh token)
 */

import { env } from "cloudflare:workers";
import type { MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { jwt } from "hono/jwt";
import { jsonResponse } from "../lib/http";
import { verifyToken, type AuthTokenPayload } from "../lib/jwt";

/** Authenticated user info extracted from JWT */
export type AuthenticatedUser = {
  userId: string;
  username: string;
};

/** Request variables passed through middleware */
type Variables = {
  authenticatedUser: AuthenticatedUser;
};

/**
 * Middleware for requiring valid JWT authentication.
 * Validates access token and stores user info in request context.
 * 
 * Falls back to manual token verification if Hono JWT fails.
 * This ensures compatibility with runtime environments where
 * Hono JWT middleware may not be fully initialized.
 */
export const requireAuth: MiddlewareHandler<{ Variables: Variables }> = async (c, next) => {
  try {
    const jwtMiddleware = jwt({
      secret: env.JWT_SECRET,
      alg: "HS256"
    });

    const response = await jwtMiddleware(c, async () => {
      const payload = c.get("jwtPayload") as AuthTokenPayload;

      if (payload.kind !== "access") {
        throw new HTTPException(401, {
          res: jsonResponse({ message: "Invalid access token" }, { status: 401 })
        });
      }

      c.set("authenticatedUser", {
        userId: payload.sub,
        username: payload.username
      });

      await next();
    });

    if (!(response instanceof Response)) {
      return response;
    }

    const contentType = response.headers.get("content-type") ?? "";

    if (response.status >= 400 && !contentType.includes("application/json")) {
      const headers = Object.fromEntries(
        Array.from(response.headers.entries()).filter(([key]) => key.toLowerCase() !== "content-type")
      );

      return jsonResponse({ message: await response.text() }, { status: response.status, headers });
    }

    return response;
  } catch {
    const header = c.req.raw.headers.get("authorization") ?? "";

    if (!header.toLowerCase().startsWith("bearer ")) {
      return jsonResponse({ message: "Missing bearer token" }, { status: 401 });
    }

    const token = header.slice(7).trim();

    try {
      const payload = verifyToken(token, env.JWT_SECRET);

      if (payload.kind !== "access") {
        return jsonResponse({ message: "Invalid access token" }, { status: 401 });
      }

      c.set("authenticatedUser", {
        userId: payload.sub,
        username: payload.username
      });

      await next();
    } catch {
      return jsonResponse({ message: "Invalid or expired token" }, { status: 401 });
    }
  }
};