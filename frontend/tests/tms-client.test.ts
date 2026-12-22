import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import test from "node:test";
import {
  idempotencyKeyFor,
  TmsClient,
  TmsValidationError,
  TokenBucketRateLimiter,
  type NdrEvent,
  type RateLimiter,
  type Shipment,
  type ShippingSlot,
  type WriteOpRecord,
  type WriteOpStore,
} from "../lib/tms/client";

class MemoryWriteOpStore implements WriteOpStore {
  rows = new Map<string, WriteOpRecord>();

  async claim(input: {
    idempotency_key: string;
    awb: string;
    action: string;
    payload_hash: string;
  }) {
    const existing = this.rows.get(input.idempotency_key);
    if (existing) return { record: { ...existing }, created: false };
    const record: WriteOpRecord = {
      ...input,
      status: "pending",
      response: null,
    };
    this.rows.set(input.idempotency_key, record);
    return { record: { ...record }, created: true };
  }

  async markDone(key: string, response: unknown) {
    const row = this.rows.get(key);
    if (row) {
      row.status = "done";
      row.response = response;
    }
  }

  async markFailed(key: string, error: unknown) {
    const row = this.rows.get(key);
    if (row) {
      row.status = "failed";
      row.response = error;
    }
  }
}

interface Fault {
  status: number;
  retryAfter?: string;
}

class FakeTms {
  shipments = new Map<string, Shipment>();
  ndrEvents: NdrEvent[] = [];
  idempotency = new Map<string, unknown>();
  faults: Fault[] = [];
  requests: { method: string; url: string; idempotencyKey?: string }[] = [];
  writeAttempts = 0;
  dropNextWriteResponse = false;
  respond409OnNextWrite = false;
  todayIst = istToday();
  private server = createServer((req, res) => void this.handle(req, res));
  baseUrl = "";

  addShipment(shipment: Shipment): void {
    this.shipments.set(shipment.awb, shipment);
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const address = this.server.address();
    if (!address || typeof address === "string") throw new Error("no address");
    this.baseUrl = `http://127.0.0.1:${address.port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve, reject) =>
      this.server.close((err) => (err ? reject(err) : resolve())),
    );
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", this.baseUrl);
    const method = req.method ?? "GET";
    this.requests.push({
      method,
      url: url.pathname + url.search,
      idempotencyKey: req.headers["idempotency-key"] as string | undefined,
    });

    const fault = this.faults.shift();
    if (fault) {
      if (fault.retryAfter) res.setHeader("Retry-After", fault.retryAfter);
      res.writeHead(fault.status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "FAULT", message: "injected" } }));
      return;
    }

    if (method === "GET" && url.pathname === "/v1/ndr") {
      this.handleListNdr(url, res);
      return;
    }

    if (method === "GET" && url.pathname.startsWith("/v1/pincodes/")) {
      const pincode = url.pathname.split("/").pop() ?? "";
      const valid = /^\d{6}$/.test(pincode);
      const serviceable = valid && pincode !== "000000";
      this.send(res, 200, { pincode, valid, serviceable });
      return;
    }

    if (method === "GET" && url.pathname.startsWith("/v1/shipments/")) {
      const awb = decodeURIComponent(url.pathname.split("/").pop() ?? "");
      const shipment = this.shipments.get(awb);
      if (!shipment) {
        this.send(res, 404, { error: { code: "NOT_FOUND", message: "no shipment" } });
        return;
      }
      this.send(res, 200, shipment);
      return;
    }

    if (method === "POST" && url.pathname.startsWith("/v1/shipments/")) {
      await this.handleWrite(req, res, url);
      return;
    }

    this.send(res, 404, { error: { code: "NOT_FOUND", message: "unknown route" } });
  }

  private handleListNdr(url: URL, res: ServerResponse): void {
    const awb = url.searchParams.get("awb");
    const page = Number(url.searchParams.get("page") ?? "1");
    const perPage = Number(url.searchParams.get("per_page") ?? "50");
    const filtered = awb
      ? this.ndrEvents.filter((event) => event.awb === awb)
      : this.ndrEvents;
    const start = (page - 1) * perPage;
    const data = filtered.slice(start, start + perPage);
    const nextPage = start + perPage < filtered.length ? page + 1 : null;
    this.send(res, 200, {
      data,
      page,
      per_page: perPage,
      total: filtered.length,
      next_page: nextPage,
    });
  }

  private async handleWrite(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> {
    const parts = url.pathname.split("/").filter(Boolean);
    const awb = decodeURIComponent(parts[2] ?? "");
    const action = parts[3] ?? "";
    const shipment = this.shipments.get(awb);
    if (!shipment) {
      this.send(res, 404, { error: { code: "NOT_FOUND", message: "no shipment" } });
      return;
    }

    const raw = await new Promise<string>((resolve) => {
      let data = "";
      req.on("data", (chunk) => (data += chunk));
      req.on("end", () => resolve(data));
    });
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    this.writeAttempts += 1;

    const key = req.headers["idempotency-key"] as string | undefined;
    if (key && this.idempotency.has(key)) {
      this.send(res, 200, this.idempotency.get(key));
      return;
    }

    if (action === "address") {
      const pincode = String(body.pincode ?? "");
      if (!/^\d{6}$/.test(pincode) || pincode === "000000") {
        this.send(res, 422, {
          error: { code: "BAD_PINCODE", message: "pincode must be a serviceable 6-digit code" },
        });
        return;
      }
      shipment.address = {
        line1: String(body.line1 ?? shipment.address.line1),
        city: String(body.city ?? shipment.address.city),
        pincode,
      };
      shipment.timeline.push({
        at: new Date().toISOString(),
        event: "ADDRESS_UPDATED",
        detail: `${shipment.address.line1}, ${pincode}`,
      });
    } else if (action === "reattempt") {
      const date = String(body.date ?? "");
      const slot = String(body.slot ?? "");
      const maxDate = addDays(this.todayIst, 3);
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        date < this.todayIst ||
        date > maxDate ||
        dayOfWeek(date) === 0
      ) {
        this.send(res, 422, {
          error: {
            code: "BAD_DATE",
            message: `date must be between ${this.todayIst} and ${maxDate} and not Sunday`,
          },
        });
        return;
      }
      if (!["morning", "afternoon", "evening"].includes(slot)) {
        this.send(res, 422, {
          error: { code: "BAD_SLOT", message: "slot must be morning, afternoon or evening" },
        });
        return;
      }
      shipment.next_attempt = {
        date,
        slot: slot as ShippingSlot,
      };
      shipment.status = "REATTEMPT_SCHEDULED";
      shipment.timeline.push({
        at: new Date().toISOString(),
        event: "REATTEMPT_SCHEDULED",
        detail: `${body.date} ${slot}`,
      });
    } else if (action === "payment-mode") {
      shipment.payment_mode = "PREPAID";
      shipment.payment_link = "https://pay.example/test";
      shipment.timeline.push({
        at: new Date().toISOString(),
        event: "PAYMENT_MODE_UPDATED",
        detail: "prepaid",
      });
    } else if (action === "rto") {
      shipment.status = "RTO";
      shipment.timeline.push({
        at: new Date().toISOString(),
        event: "RTO_CONFIRMED",
        detail: String(body.reason ?? ""),
      });
    } else if (action === "opt-out") {
      shipment.opted_out = true;
      shipment.timeline.push({
        at: new Date().toISOString(),
        event: "OPTED_OUT",
      });
    } else {
      this.send(res, 404, { error: { code: "NOT_FOUND", message: "unknown action" } });
      return;
    }

    const response = {
      awb: shipment.awb,
      status: shipment.status,
      next_attempt: shipment.next_attempt,
      address: shipment.address,
      payment_mode: shipment.payment_mode,
      payment_link: shipment.payment_link ?? null,
      opted_out: shipment.opted_out,
    };
    if (key) this.idempotency.set(key, response);

    if (this.dropNextWriteResponse) {
      this.dropNextWriteResponse = false;
      req.socket.destroy();
      return;
    }

    if (this.respond409OnNextWrite) {
      this.respond409OnNextWrite = false;
      this.send(res, 409, { error: { code: "DUPLICATE", message: "already applied" } });
      return;
    }

    this.send(res, 200, response);
  }

  private send(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  }
}

function makeShipment(awb: string): Shipment {
  return {
    awb,
    brand: "TestBrand",
    status: "NDR",
    payment_mode: "COD",
    cod_amount: 499,
    address: { line1: "1 Test Street", city: "Mumbai", pincode: "400013" },
    next_attempt: null,
    opted_out: false,
    payment_link: null,
    timeline: [
      {
        at: "2026-12-20T10:00:00.000Z",
        event: "DELIVERY_FAILED",
        detail: "CUSTOMER_NOT_REACHABLE",
      },
    ],
  };
}

function istToday(): string {
  return new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function dayOfWeek(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

function nextDeliveryDate(today = istToday()): string {
  let d = addDays(today, 1);
  while (dayOfWeek(d) === 0) d = addDays(d, 1);
  return d;
}

function makeNdr(index: number): NdrEvent {
  return {
    ndr_id: `NDR${index}`,
    awb: `AWB${index}`,
    brand: "TestBrand",
    reason_code: "CUSTOMER_NOT_REACHABLE",
    attempt_no: 1,
    attempted_at: "2026-12-20T10:00:00.000Z",
    payment_mode: "COD",
    cod_amount: 499,
    customer: { name: "Test", phone: "9000000000", preferred_language: null },
    address: { line1: "1 Test Street", city: "Mumbai", pincode: "400013" },
    items: [],
    status: "open",
  };
}

class StubLimiter implements RateLimiter {
  penalties: number[] = [];
  async acquire(): Promise<void> {}
  penalize(waitMs: number): void {
    this.penalties.push(waitMs);
  }
}

async function setup() {
  const tms = new FakeTms();
  await tms.start();
  const store = new MemoryWriteOpStore();
  const limiter = new StubLimiter();
  const sleeps: number[] = [];
  const client = new TmsClient({
    apiKey: "test-key",
    baseUrl: tms.baseUrl,
    writeStore: store,
    rateLimiter: limiter,
    maxRetries: 4,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  return { tms, store, limiter, sleeps, client };
}

test("retries 5xx responses and succeeds", async () => {
  const { tms, client, sleeps } = await setup();
  tms.addShipment(makeShipment("AWB1"));
  tms.faults.push({ status: 500 }, { status: 502 });

  const shipment = await client.getShipment("AWB1");

  assert.equal(shipment.awb, "AWB1");
  assert.equal(tms.requests.length, 3);
  assert.equal(sleeps.length, 2);
  await tms.stop();
});

test("honours Retry-After on 429 and penalizes the key limiter", async () => {
  const { tms, client, sleeps, limiter } = await setup();
  tms.addShipment(makeShipment("AWB1"));
  tms.faults.push({ status: 429, retryAfter: "2" });

  await client.getShipment("AWB1");

  assert.ok(sleeps.includes(2000));
  assert.deepEqual(limiter.penalties, [2000]);
  await tms.stop();
});

test("listAllNdr drains every page", async () => {
  const { tms, client } = await setup();
  tms.ndrEvents = [1, 2, 3, 4, 5].map(makeNdr);

  const events = await client.listAllNdr({ perPage: 2 });

  assert.equal(events.length, 5);
  assert.deepEqual(
    tms.requests.map((r) => r.url),
    [
      "/v1/ndr?page=1&per_page=2",
      "/v1/ndr?page=2&per_page=2",
      "/v1/ndr?page=3&per_page=2",
    ],
  );
  await tms.stop();
});

test("getNdrByAwb and checkPincode read the expected shapes", async () => {
  const { tms, client } = await setup();
  tms.ndrEvents = [makeNdr(1), makeNdr(2)];

  const ndr = await client.getNdrByAwb("AWB2");
  assert.equal(ndr?.ndr_id, "NDR2");

  const good = await client.checkPincode("400013");
  assert.deepEqual(good, { pincode: "400013", valid: true, serviceable: true });

  const bad = await client.checkPincode("000000");
  assert.equal(bad.valid, true);
  assert.equal(bad.serviceable, false);
  await tms.stop();
});

test("idempotency key is stable across payload key order", () => {
  const a = idempotencyKeyFor("AWB1", "reattempt", {
    date: "2026-12-23",
    slot: "morning",
  });
  const b = idempotencyKeyFor("AWB1", "reattempt", {
    slot: "morning",
    date: "2026-12-23",
  });
  const c = idempotencyKeyFor("AWB1", "reattempt", {
    date: "2026-12-23",
    slot: "evening",
  });

  assert.equal(a, b);
  assert.notEqual(a, c);
});

test("repeating a write short-circuits and leaves one timeline event", async () => {
  const { tms, client, store } = await setup();
  tms.addShipment(makeShipment("AWB1"));
  const payload = {
    date: nextDeliveryDate(tms.todayIst),
    slot: "morning" as const,
    note: "test",
  };

  const first = await client.scheduleReattempt("AWB1", payload);
  const second = await client.scheduleReattempt("AWB1", payload);

  assert.equal(first.next_attempt?.slot, "morning");
  assert.deepEqual(second.next_attempt, first.next_attempt);
  assert.equal(tms.writeAttempts, 1);
  assert.equal(
    tms.shipments.get("AWB1")?.timeline.filter((e) => e.event === "REATTEMPT_SCHEDULED")
      .length,
    1,
  );
  assert.equal(store.rows.size, 1);
  assert.equal([...store.rows.values()][0].status, "done");
  await tms.stop();
});

test("lost write response is retried with the same key and applied once", async () => {
  const { tms, client, store } = await setup();
  tms.addShipment(makeShipment("AWB1"));
  tms.dropNextWriteResponse = true;

  const shipment = await client.scheduleReattempt("AWB1", {
    date: nextDeliveryDate(tms.todayIst),
    slot: "evening",
  });

  assert.equal(shipment.next_attempt?.slot, "evening");
  const writeRequests = tms.requests.filter((r) => r.method === "POST");
  assert.equal(writeRequests.length, 2);
  assert.equal(writeRequests[0].idempotencyKey, writeRequests[1].idempotencyKey);
  assert.equal(
    tms.shipments.get("AWB1")?.timeline.filter((e) => e.event === "REATTEMPT_SCHEDULED")
      .length,
    1,
  );
  assert.equal([...store.rows.values()][0].status, "done");
  await tms.stop();
});

test("exhausted retries reconcile from shipment timeline", async () => {
  const tms = new FakeTms();
  await tms.start();
  tms.addShipment(makeShipment("AWB1"));
  tms.dropNextWriteResponse = true;
  const store = new MemoryWriteOpStore();
  const client = new TmsClient({
    apiKey: "test-key",
    baseUrl: tms.baseUrl,
    writeStore: store,
    rateLimiter: new StubLimiter(),
    maxRetries: 0,
    sleep: async () => {},
  });

  const shipment = await client.scheduleReattempt("AWB1", {
    date: nextDeliveryDate(tms.todayIst),
    slot: "morning",
  });

  assert.equal(shipment.next_attempt?.slot, "morning");
  assert.equal(tms.writeAttempts, 1);
  assert.equal([...store.rows.values()][0].status, "done");
  await tms.stop();
});

test("409 conflict is treated as success and reconciled", async () => {
  const { tms, client, store } = await setup();
  tms.addShipment(makeShipment("AWB1"));
  tms.respond409OnNextWrite = true;

  const shipment = await client.scheduleReattempt("AWB1", {
    date: nextDeliveryDate(tms.todayIst),
    slot: "morning",
  });

  assert.equal(shipment.next_attempt?.slot, "morning");
  assert.equal([...store.rows.values()][0].status, "done");
  await tms.stop();
});

test("invalid pincode is rejected with BAD_PINCODE, not retried, and cached as failed", async () => {
  const { tms, client, store } = await setup();
  tms.addShipment(makeShipment("AWB1"));
  const payload = {
    line1: "Flat 2",
    landmark: "Park",
    city: "Mumbai",
    pincode: "41102",
  };

  await assert.rejects(
    () => client.updateAddress("AWB1", payload),
    (error: unknown) =>
      error instanceof TmsValidationError && error.code === "BAD_PINCODE",
  );
  assert.equal(tms.writeAttempts, 1);
  assert.equal([...store.rows.values()][0].status, "failed");
  assert.equal(
    tms.shipments.get("AWB1")?.timeline.filter((e) => e.event === "ADDRESS_UPDATED")
      .length,
    0,
  );

  await assert.rejects(
    () => client.updateAddress("AWB1", payload),
    (error: unknown) =>
      error instanceof TmsValidationError && error.code === "BAD_PINCODE",
  );
  assert.equal(tms.writeAttempts, 1);
  await tms.stop();
});

test("out-of-range reattempt date is rejected with BAD_DATE and leaves timeline unchanged", async () => {
  const { tms, client, store } = await setup();
  tms.addShipment(makeShipment("AWB1"));
  const tooFar = addDays(tms.todayIst, 4);

  await assert.rejects(
    () => client.scheduleReattempt("AWB1", { date: tooFar, slot: "morning" }),
    (error: unknown) =>
      error instanceof TmsValidationError && error.code === "BAD_DATE",
  );

  assert.equal(tms.writeAttempts, 1);
  assert.equal([...store.rows.values()][0].status, "failed");
  assert.equal(
    tms.shipments.get("AWB1")?.timeline.filter((e) => e.event === "REATTEMPT_SCHEDULED")
      .length,
    0,
  );
  await tms.stop();
});

test("Sunday reattempt date is rejected with BAD_DATE", async () => {
  const { tms, client } = await setup();
  tms.todayIst = "2026-12-24";
  tms.addShipment(makeShipment("AWB1"));

  await assert.rejects(
    () =>
      client.scheduleReattempt("AWB1", { date: "2026-12-27", slot: "morning" }),
    (error: unknown) =>
      error instanceof TmsValidationError && error.code === "BAD_DATE",
  );

  assert.equal(
    tms.shipments.get("AWB1")?.timeline.filter((e) => e.event === "REATTEMPT_SCHEDULED")
      .length,
    0,
  );
  await tms.stop();
});

test("bad slot is rejected with BAD_SLOT", async () => {
  const { tms, client } = await setup();
  tms.addShipment(makeShipment("AWB1"));

  await assert.rejects(
    () =>
      client.scheduleReattempt("AWB1", {
        date: nextDeliveryDate(tms.todayIst),
        slot: "midnight" as ShippingSlot,
      }),
    (error: unknown) =>
      error instanceof TmsValidationError && error.code === "BAD_SLOT",
  );
  await tms.stop();
});

test("token bucket waits for refill and respects penalize", async () => {
  let now = 0;
  const waits: number[] = [];
  const limiter = new TokenBucketRateLimiter({
    capacity: 2,
    refillPerMinute: 60,
    now: () => now,
    sleep: async (ms) => {
      waits.push(ms);
      now += ms;
    },
  });

  await limiter.acquire();
  await limiter.acquire();
  assert.deepEqual(waits, []);

  await limiter.acquire();
  assert.deepEqual(waits, [1000]);

  limiter.penalize(5000);
  await limiter.acquire();
  assert.deepEqual(waits, [1000, 5000]);
});
