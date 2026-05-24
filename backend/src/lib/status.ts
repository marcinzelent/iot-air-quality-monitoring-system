/**
 * Room status classification and automatic window control logic.
 * 
 * Thresholds:
 * - Good: CO2 < 800 ppm (healthy air quality)
 * - Moderate: 800-1200 ppm (acceptable, open window slightly)
 * - Poor: > 1200 ppm (poor air quality, open window wider)
 */

/** Classification of room air quality based on CO2 level */
export type RoomStatus = "good" | "moderate" | "poor";

/**
 * Classifies room air quality based on CO2 concentration.
 * 
 * @param {number} co2 - CO2 level in ppm
 * @returns {RoomStatus} Classification (good/moderate/poor)
 */
export function computeRoomStatus(co2: number): RoomStatus {
  // Healthy air quality
  if (co2 < 800) {
    return "good";
  }

  // Acceptable but declining air quality
  if (co2 < 1200) {
    return "moderate";
  }

  // Poor air quality - needs ventilation
  return "poor";
}

/**
 * Calculates automatic window angle based on CO2 level.
 * Returns null if window is in good state (no action needed).
 * 
 * Automation:
 * - Good: null (no automatic control)
 * - Moderate: 30° (slight opening)
 * - Poor: 60° (wider opening)
 * 
 * @param {number} co2 - CO2 level in ppm
 * @returns {number | null} Target window angle (0-90) or null for no change
 */
export function computeAutomaticWindowAngle(co2: number): number | null {
  const status = computeRoomStatus(co2);

  // Moderate air quality - open window 30 degrees
  if (status === "moderate") {
    return 30;
  }

  // Poor air quality - open window 60 degrees
  if (status === "poor") {
    return 60;
  }

  // Good air quality - no automatic control needed
  return null;
}

/**
 * Truncates a timestamp to the start of an interval for aggregation.
 * Used for grouping measurements into hourly or daily buckets.
 * 
 * @param {Date} timestamp - The timestamp to truncate
 * @param {string} interval - Either "hour" or "day"
 * @returns {string} ISO timestamp truncated to interval start
 */
export function truncateToInterval(timestamp: Date, interval: "hour" | "day"): string {
  const date = new Date(timestamp.getTime());

  // Truncate to start of day (00:00:00.000 UTC)
  if (interval === "day") {
    date.setUTCHours(0, 0, 0, 0);
  } else {
    // Truncate to start of hour (XX:00:00.000 UTC)
    date.setUTCMinutes(0, 0, 0);
  }

  return date.toISOString();
}