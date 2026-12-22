export type NdrReasonCode =
  | "CUSTOMER_NOT_REACHABLE"
  | "ADDRESS_ISSUE"
  | "CUSTOMER_REFUSED"
  | "FUTURE_DELIVERY_REQUESTED"
  | "COD_NOT_READY";

export interface NdrEvent {
  ndr_id: string;
  awb: string;
  brand: string;
  reason_code: NdrReasonCode | string;
  courier_remark?: string;
  attempt_no: number;
  attempted_at: string;
  payment_mode: "COD" | "PREPAID" | string;
  cod_amount: number;
  customer: {
    name: string;
    phone: string;
    preferred_language: string | null;
  };
  address: {
    line1: string;
    city: string;
    pincode: string;
  };
  items: { sku: string; name: string; qty: number }[];
  status?: string;
}

export interface NdrListResponse {
  data: NdrEvent[];
  page: number;
  per_page: number;
  total: number;
  next_page: number | null;
}

export interface ShipmentAddress {
  line1: string;
  city: string;
  pincode: string;
  landmark?: string;
}

export interface ShipmentTimelineEntry {
  at: string;
  event: string;
  detail?: string;
}

export interface Shipment {
  awb: string;
  brand: string;
  status: string;
  payment_mode: string;
  cod_amount: number;
  address: ShipmentAddress;
  next_attempt: { date: string; slot: ShippingSlot } | null;
  opted_out: boolean;
  payment_link?: string | null;
  timeline: ShipmentTimelineEntry[];
}

export interface PincodeResult {
  pincode: string;
  valid: boolean;
  serviceable: boolean;
}

export type ShippingSlot = "morning" | "afternoon" | "evening";

export interface ReattemptPayload {
  date: string;
  slot: ShippingSlot;
  note?: string;
}

export interface AddressPayload {
  line1: string;
  landmark: string;
  city: string;
  pincode: string;
}

export interface RtoPayload {
  reason: string;
}

export type TmsWriteAction = "reattempt" | "address" | "prepaid" | "rto" | "opt-out";

export interface WriteOpRecord {
  idempotency_key: string;
  awb: string;
  action: string;
  payload_hash: string;
  status: "pending" | "done" | "failed";
  response: unknown;
}

export interface WriteOpStore {
  claim(input: {
    idempotency_key: string;
    awb: string;
    action: string;
    payload_hash: string;
  }): Promise<{ record: WriteOpRecord; created: boolean }>;
  markDone(idempotency_key: string, response: unknown): Promise<void>;
  markFailed(idempotency_key: string, error: unknown): Promise<void>;
}
