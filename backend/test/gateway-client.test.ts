import assert from "node:assert/strict";
import { beforeEach, afterEach, test, vi } from "vitest";
import { HttpGatewayClient } from "../src/lib/gateway-client";

const fetchSpy = vi.fn();

beforeEach(() => {
  fetchSpy.mockReset();
  vi.stubGlobal("fetch", fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("sends a loriot tx downlink payload", async () => {
  fetchSpy.mockResolvedValue({
    ok: true,
    json: async () => ({ downlinkId: "tx-1", accepted: true }),
    text: async () => ""
  });

  const client = new HttpGatewayClient({
    endpoint: "https://example.com/1/rest",
    authToken: "token",
    appId: "APP1",
    deviceEui: "0102030405060708",
    port: 1,
    confirmed: false,
    priority: 2
  });

  const response = await client.sendGatewayCommand({
    command: 1,
    roomId: 1,
    angle: 60,
  });

  assert.equal(response.downlinkId, "tx-1");
  assert.equal(response.accepted, true);
  assert.equal(response.transport, "http");
  assert.equal(fetchSpy.mock.calls.length, 1);

  const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
  assert.equal(url, "https://example.com/1/rest");
  assert.equal(init.method, "POST");
  assert.equal(init.headers instanceof Headers || typeof init.headers === "object", true);
  assert.deepEqual(JSON.parse(init.body as string), {
    cmd: "tx",
    EUI: "0102030405060708",
    port: 1,
    confirmed: false,
    priority: 2,
    data: "01013C",
    appid: "APP1"
  });
});

test("encodes a reset time command", async () => {
  fetchSpy.mockResolvedValue({
    ok: true,
    json: async () => ({ downlinkId: "tx-2", accepted: true }),
    text: async () => ""
  });

  const client = new HttpGatewayClient({
    endpoint: "https://example.com/1/rest",
    authToken: "",
    appId: "APP1",
    deviceEui: "0102030405060708",
    port: 1,
    confirmed: true,
    priority: 0
  });

  await client.sendGatewayCommand({ command: 0 });

  const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
  assert.deepEqual(JSON.parse(init.body as string), {
    cmd: "tx",
    EUI: "0102030405060708",
    port: 1,
    confirmed: true,
    priority: 0,
    data: "00",
    appid: "APP1"
  });
});

test("rejects when required window data is missing", async () => {
  fetchSpy.mockResolvedValue({
    ok: true,
    json: async () => ({ downlinkId: "tx-3", accepted: true }),
    text: async () => ""
  });

  const client = new HttpGatewayClient({
    endpoint: "https://example.com/1/rest",
    authToken: "token",
    appId: "APP1",
    deviceEui: "0102030405060708",
    port: 1,
    confirmed: true,
    priority: 0
  });

  await assert.rejects(() => client.sendGatewayCommand({ command: 1, roomId: 1 }), /Missing command data/);
  assert.equal(fetchSpy.mock.calls.length, 0);
});

test("throws when gateway response is not ok", async () => {
  fetchSpy.mockResolvedValue({
    ok: false,
    status: 503,
    statusText: "Service Unavailable",
    json: async () => ({ message: "unavailable" }),
    text: async () => "upstream down"
  });

  const client = new HttpGatewayClient({
    endpoint: "https://example.com/1/rest",
    authToken: "token",
    appId: "APP1",
    deviceEui: "0102030405060708",
    port: 1,
    confirmed: true,
    priority: 0
  });

  await assert.rejects(() => client.sendGatewayCommand({ command: 0 }), /Gateway responded with 503/);
  assert.equal(fetchSpy.mock.calls.length, 1);
});

test("propagates fetch failures", async () => {
  fetchSpy.mockRejectedValue(new Error("network down"));

  const client = new HttpGatewayClient({
    endpoint: "https://example.com/1/rest",
    authToken: "token",
    appId: "APP1",
    deviceEui: "0102030405060708",
    port: 1,
    confirmed: true,
    priority: 0
  });

  await assert.rejects(() => client.sendGatewayCommand({ command: 0 }), /network down/);
  assert.equal(fetchSpy.mock.calls.length, 1);
});