/**
 * Structured logging utility with JSON output.
 * Logs include timestamp, request ID, level, and message/data.
 */

/**
 * Creates a logger instance with optional request context.
 * @param {object|string} context - Request ID or context object
 * @returns {object} Logger with info/warn/error/debug methods
 */
export function createLogger(context?: { requestId?: string } | string | undefined) {
  // Extract request ID from context (string or object)
  const requestId = typeof context === 'string' ? context : context?.requestId;

  // Helper to format log entries as JSON with metadata
  function build(entry: Record<string, unknown>) {
    return JSON.stringify({ timestamp: new Date().toISOString(), requestId: requestId ?? null, ...entry });
  }

  // Return logger object with level-specific methods
  return {
    /** Log informational message */
    info: (message: string, data?: unknown) => console.log(build({ level: 'info', message, data })),
    /** Log warning message */
    warn: (message: string, data?: unknown) => console.warn(build({ level: 'warn', message, data })),
    /** Log error message with error object */
    error: (message: string, error?: unknown, data?: unknown) => console.error(build({ level: 'error', message, error: error instanceof Error ? error.message : error, data })),
    /** Log debug message (for development) */
    debug: (message: string, data?: unknown) => console.debug(build({ level: 'debug', message, data }))
  };
}

export default createLogger;
