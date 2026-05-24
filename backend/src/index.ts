/**
 * Main entry point for the Cloudflare Worker.
 * This module initializes the app once and reuses it for subsequent requests.
 * Errors during app creation are cached to fail fast on subsequent requests.
 */

import { env } from "cloudflare:workers";
import { AppDatabase } from "./lib/database";
import { createApp } from "./app";

// Cache the app promise to avoid recreating it on every request
let appPromise: Promise<Awaited<ReturnType<typeof createApp>>> | undefined;
// Cache initialization errors to fail fast on subsequent requests
let initError: Error | undefined;

export default {
  /**
   * Handles incoming HTTP requests from Cloudflare Workers.
   * 
   * @param {Request} request - The incoming HTTP request
   * @returns {Promise<Response>} The HTTP response
   * @throws {Error} If the app failed to initialize
   */
  async fetch(request: Request): Promise<Response> {
    // If initialization failed, rethrow the cached error
    if (initError) throw initError;

    try {
      // Initialize app once and reuse for all subsequent requests
      appPromise ??= createApp(new AppDatabase(env.DB));
      const app = await appPromise;
      return app.fetch(request);
    } catch (error) {
      // Cache the error so future requests fail fast without retry attempts
      initError = error as Error;
      throw error;
    }
  }
};