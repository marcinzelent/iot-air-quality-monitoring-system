import dotenv from "dotenv";

dotenv.config();

function readString(name: string): string {
  return process.env[name]?.trim() ?? "";
}

export const env = {
  DB: undefined,
  NODE_ENV: readString("NODE_ENV"),
  JWT_SECRET: readString("JWT_SECRET"),
  JWT_REFRESH_SECRET: readString("JWT_REFRESH_SECRET"),
  ADMIN_USERNAME: readString("ADMIN_USERNAME"),
  ADMIN_PASSWORD: readString("ADMIN_PASSWORD"),
  WEBHOOK_AUTH_TOKEN: readString("WEBHOOK_AUTH_TOKEN"),
  // Integration tests must stay hermetic and never call external downlink APIs.
  // Keep LORIOT_DOWNLINK_URL empty unless a test explicitly overrides it.
  LORIOT_DOWNLINK_URL: readString("TEST_LORIOT_DOWNLINK_URL"),
  LORIOT_AUTH_TOKEN: readString("LORIOT_AUTH_TOKEN"),
  LORIOT_APP_ID: readString("LORIOT_APP_ID"),
  LORIOT_DEVICE_EUI: readString("LORIOT_DEVICE_EUI"),
  LORIOT_PORT: readString("LORIOT_PORT"),
  LORIOT_CONFIRMED: readString("LORIOT_CONFIRMED"),
  LORIOT_PRIORITY: readString("LORIOT_PRIORITY")
};