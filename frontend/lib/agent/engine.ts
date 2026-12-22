import type { LLMProvider } from "../llm";
import { TmsError, TmsValidationError } from "../tms/errors";
import type { AddressPayload, ReattemptPayload } from "../tms/types";
import {
  addDays,
  detectLanguage,
  istDateString,
  validatePincode,
  validateReattempt,
  type ShippingSlot,
  type SupportedLanguage,
} from "./policy";
import { maskText, type PiiContext } from "./pii";
import {
  confirmAddress,
  confirmReattempt,
  greetingFor,
  message,
  offTopicRedirect,
  pincodeUnserviceable,
  reattemptScheduled,
  reminderFor,
} from "./replies";
import {
  analyzeMessage,
  classifyDeterministic,
  detectAffirmative,
  type NluResult,
} from "./nlu";

export type ConversationPhase =
  | "collecting"
  | "confirming"
  | "done"
  | "closed"
  | "opted_out"
  | "needs_human";

export type PendingAction = "reattempt" | "address" | "prepaid" | "rto";

export interface CollectedFields {
  date?: string;
  slot?: ShippingSlot;
  line1?: string;
  landmark?: string;
  pincode?: string;
  city?: string;
}

export interface AgentContext {
  collected: CollectedFields;
  pending?: PendingAction;
  lastAsked?: string;
  reminderSent?: boolean;
  lastPolicy?: string;
}

export interface ConversationSnapshot {
  awb: string;
  brand: string;
  reasonCode: string;
  city: string;
  language: SupportedLanguage;
  state: ConversationPhase;
  context: AgentContext;
  outcome: string | null;
  needsHuman?: boolean;
}

export interface TmsOps {
  checkPincode(pincode: string): Promise<{ valid: boolean; serviceable: boolean }>;
  scheduleReattempt(awb: string, payload: ReattemptPayload): Promise<unknown>;
  updateAddress(awb: string, payload: AddressPayload): Promise<unknown>;
  switchToPrepaid(awb: string): Promise<unknown>;
  confirmRto(awb: string, reason: string): Promise<unknown>;
  optOut(awb: string): Promise<unknown>;
}

export interface EngineEvent {
  type: string;
  payload?: Record<string, unknown>;
}

export interface EngineDeps {
  tms: TmsOps;
  llm?: LLMProvider;
  now?: () => Date;
  events?: (event: EngineEvent) => void | Promise<void>;
}

export interface EngineTurn {
  state: ConversationSnapshot;
  messages: string[];
}

export interface StartConversationInput {
  awb: string;
  brand: string;
  reasonCode: string;
  city: string;
  preferredLanguage?: string | null;
}

function normalizeLanguage(value?: string | null): SupportedLanguage | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  if (v === "en" || v === "english") return "en";
  if (v === "hi" || v === "hindi" || v === "हिंदी" || v === "हिन्दी") return "hi";
  if (v === "hinglish") return "hinglish";
  if (v === "ta" || v === "tamil" || v === "தமிழ்") return "ta";
  return null;
}

function cloneSnapshot(snapshot: ConversationSnapshot): ConversationSnapshot {
  return {
    ...snapshot,
    context: {
      ...snapshot.context,
      collected: { ...snapshot.context.collected },
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function maskAll(
  text: string,
  customer: PiiContext,
  collected: Partial<CollectedFields>,
): string {
  const first = maskText(text, customer);
  return maskText(first, {
    addressLine1: collected.line1,
    landmark: collected.landmark,
    pincode: collected.pincode,
  });
}

export class ConversationEngine {
  private readonly tms: TmsOps;
  private readonly llm?: LLMProvider;
  private readonly now: () => Date;
  private readonly events?: (event: EngineEvent) => void | Promise<void>;

  constructor(deps: EngineDeps) {
    this.tms = deps.tms;
    this.llm = deps.llm;
    this.now = deps.now ?? (() => new Date());
    this.events = deps.events;
  }

  private async emit(
    type: string,
    payload: Record<string, unknown> = {},
  ): Promise<void> {
    await this.events?.({ type, payload });
  }

  private async emitOut(
    state: ConversationSnapshot,
    text: string,
    customer?: PiiContext,
  ): Promise<void> {
    const masked = maskAll(text, customer ?? {}, state.context.collected);
    await this.emit("message.out", { text: masked });
  }

  async startConversation(
    input: StartConversationInput,
  ): Promise<EngineTurn> {
    const language = normalizeLanguage(input.preferredLanguage) ?? "en";
    const state: ConversationSnapshot = {
      awb: input.awb,
      brand: input.brand,
      reasonCode: input.reasonCode,
      city: input.city,
      language,
      state: "collecting",
      context: { collected: {} },
      outcome: null,
      needsHuman: false,
    };

    await this.emit("conversation.started", {
      reasonCode: input.reasonCode,
      language,
    });

    const greeting = greetingFor(input.reasonCode, language, input.brand);
    await this.emitOut(state, greeting);

    return { state, messages: [greeting] };
  }

  async handleMessage(
    snapshot: ConversationSnapshot,
    text: string,
    customer: PiiContext = {},
  ): Promise<EngineTurn> {
    const state = cloneSnapshot(snapshot);
    await this.emit("message.in");

    if (
      state.state === "done" ||
      state.state === "closed" ||
      state.state === "opted_out" ||
      state.state === "needs_human"
    ) {
      return { state, messages: [] };
    }

    const detected = detectLanguage(text);
    if (detected !== "en" || state.language === "en") {
      state.language = detected;
    }

    const basic = classifyDeterministic(text);
    const maskedText = maskAll(text, customer, {
      line1: basic.line1 ?? undefined,
      landmark: basic.landmark ?? undefined,
      pincode: basic.pincode ?? undefined,
    });

    const nlu = await analyzeMessage({
      text,
      maskedText,
      llm: this.llm,
      reasonCode: state.reasonCode,
      brand: state.brand,
      language: state.language,
      phase: state.state,
      pending: state.context.pending,
    });

    if (nlu.intent === "stop") {
      return this.handleStop(state);
    }
    if (nlu.intent === "promise_request") {
      return this.handleNoPromise(state, customer);
    }
    if (nlu.intent === "abuse") {
      return this.handleAbuse(state, customer);
    }
    if (nlu.intent === "off_topic") {
      return this.handleOffTopic(state, customer);
    }

    if (state.state === "confirming") {
      return this.handleConfirming(state, nlu, text, customer);
    }

    return this.handleCollecting(state, nlu, text, customer);
  }

  async remind(snapshot: ConversationSnapshot): Promise<EngineTurn | null> {
    if (
      snapshot.state === "done" ||
      snapshot.state === "closed" ||
      snapshot.state === "opted_out" ||
      snapshot.state === "needs_human" ||
      snapshot.context.reminderSent
    ) {
      return null;
    }

    const state = cloneSnapshot(snapshot);
    state.context.reminderSent = true;
    state.needsHuman = true;

    const body = reminderFor(state.language, state.brand);
    await this.emit("reminder.sent");
    await this.emit("message.out", { text: body });
    return { state, messages: [body] };
  }

  private async handleStop(
    state: ConversationSnapshot,
  ): Promise<EngineTurn> {
    await this.emit("policy.stop");
    try {
      await this.emit("tms.write.started", { action: "opt_out" });
      await this.tms.optOut(state.awb);
      await this.emit("tms.write.succeeded", { action: "opt_out" });
    } catch (error) {
      await this.emit("tms.write.failed", {
        action: "opt_out",
        message: errorMessage(error),
      });
    }

    state.state = "opted_out";
    state.outcome = "opt_out";
    state.context.pending = undefined;
    state.context.lastPolicy = "opt_out";
    state.context.reminderSent = true;
    await this.emit("outcome.set", { outcome: "opt_out" });

    const body = message("stopConfirm", state.language);
    await this.emitOut(state, body);
    return { state, messages: [body] };
  }

  private async handleNoPromise(
    state: ConversationSnapshot,
    customer: PiiContext,
  ): Promise<EngineTurn> {
    state.context.lastPolicy = "no_promise";
    await this.emit("policy.no_promise");
    const body = message("noPromise", state.language);
    await this.emitOut(state, body, customer);
    return { state, messages: [body] };
  }

  private async handleAbuse(
    state: ConversationSnapshot,
    customer: PiiContext,
  ): Promise<EngineTurn> {
    state.state = "closed";
    state.outcome = "close_politely";
    state.context.pending = undefined;
    state.context.lastPolicy = "abuse";
    state.context.reminderSent = true;
    await this.emit("policy.abuse");
    await this.emit("outcome.set", { outcome: "close_politely" });

    const body = message("abuseClose", state.language);
    await this.emitOut(state, body, customer);
    return { state, messages: [body] };
  }

  private async handleOffTopic(
    state: ConversationSnapshot,
    customer: PiiContext,
  ): Promise<EngineTurn> {
    state.context.lastPolicy = "redirect";
    await this.emit("policy.off_topic");
    const body = offTopicRedirect(state.language, state.brand);
    await this.emitOut(state, body, customer);
    return { state, messages: [body] };
  }

  private async handleCollecting(
    state: ConversationSnapshot,
    nlu: NluResult,
    text: string,
    customer: PiiContext,
  ): Promise<EngineTurn> {
    if (nlu.intent === "deny_order") {
      state.context.pending = "rto";
      state.state = "confirming";
      state.context.lastAsked = "confirm";
      await this.emit("intent.deny_order");
      const body = message("confirmRto", state.language);
      await this.emitOut(state, body, customer);
      return { state, messages: [body] };
    }

    if (nlu.intent === "ask_prepaid") {
      state.context.pending = "prepaid";
      state.state = "confirming";
      state.context.lastAsked = "prepaid";
      await this.emit("intent.ask_prepaid");
      const body = message("askPrepaid", state.language);
      await this.emitOut(state, body, customer);
      return { state, messages: [body] };
    }

    if (
      state.reasonCode === "COD_NOT_READY" &&
      (nlu.intent === "confirm" || detectAffirmative(text))
    ) {
      state.context.pending = "prepaid";
      state.state = "confirming";
      return this.performWrite(state, customer);
    }

    if (nlu.intent === "provide_address") {
      return this.collectAddress(state, nlu, customer);
    }

    if (nlu.intent === "provide_delivery") {
      return this.collectDelivery(state, nlu, customer);
    }

    return this.askForReasonInfo(state, customer);
  }

  private async handleConfirming(
    state: ConversationSnapshot,
    nlu: NluResult,
    text: string,
    customer: PiiContext,
  ): Promise<EngineTurn> {
    if (nlu.intent === "provide_address") {
      return this.collectAddress(state, nlu, customer);
    }

    if (nlu.intent === "provide_delivery") {
      return this.collectDelivery(state, nlu, customer);
    }

    const confirmed =
      nlu.confirm === true ||
      nlu.intent === "confirm" ||
      detectAffirmative(text);

    if (confirmed && state.context.pending) {
      return this.performWrite(state, customer);
    }

    return this.reask(state, customer);
  }

  private async collectAddress(
    state: ConversationSnapshot,
    nlu: NluResult,
    customer: PiiContext,
  ): Promise<EngineTurn> {
    const collected = state.context.collected;
    if (nlu.line1) collected.line1 = nlu.line1;
    if (nlu.landmark) collected.landmark = nlu.landmark;
    if (nlu.pincode) collected.pincode = nlu.pincode;
    if (nlu.city) collected.city = nlu.city;

    state.context.pending = "address";
    state.context.lastAsked = "address";

    if (!collected.line1 || !collected.landmark) {
      state.state = "collecting";
      const body = message("addressGreeting", state.language, {
        brand: state.brand,
      });
      await this.emitOut(state, body, customer);
      return { state, messages: [body] };
    }

    if (!collected.pincode) {
      state.state = "collecting";
      state.context.lastAsked = "pincode";
      const body = message("askPincode", state.language);
      await this.emitOut(state, body, customer);
      return { state, messages: [body] };
    }

    const pincodeResult = await validatePincode(collected.pincode, this.tms);
    if (!pincodeResult.ok) {
      const rejected = collected.pincode;
      delete collected.pincode;
      state.state = "collecting";
      state.context.lastAsked = "pincode";
      await this.emit("pincode.rejected", { reason: pincodeResult.reason });
      const body =
        pincodeResult.reason === "unserviceable"
          ? pincodeUnserviceable(state.language, rejected)
          : message("pincodeInvalid", state.language);
      await this.emitOut(state, body, customer);
      return { state, messages: [body] };
    }

    await this.emit("pincode.checked", { ok: true });
    state.state = "confirming";
    state.context.pending = "address";
    state.context.lastAsked = "confirm";
    const body = confirmAddress(state.language, {
      line1: collected.line1,
      landmark: collected.landmark,
      city: collected.city ?? state.city,
      pincode: collected.pincode,
    });
    await this.emitOut(state, body, customer);
    return { state, messages: [body] };
  }

  private async collectDelivery(
    state: ConversationSnapshot,
    nlu: NluResult,
    customer: PiiContext,
  ): Promise<EngineTurn> {
    const collected = state.context.collected;
    const now = this.now();
    const today = istDateString(now);

    if (nlu.date) {
      collected.date = nlu.date;
    } else if (nlu.dayOffset !== null) {
      collected.date = addDays(today, nlu.dayOffset);
    }
    if (nlu.slot) collected.slot = nlu.slot;

    state.context.pending = "reattempt";
    state.context.lastAsked = "date_slot";

    if (!collected.date || !collected.slot) {
      state.state = "collecting";
      const body = message("askDateSlot", state.language);
      await this.emitOut(state, body, customer);
      return { state, messages: [body] };
    }

    const validation = validateReattempt(collected.date, collected.slot, now);
    if (!validation.ok) {
      if (validation.error === "BAD_DATE") delete collected.date;
      else delete collected.slot;
      state.state = "collecting";
      await this.emit("validation.failed", { error: validation.error });
      const body = message("invalidDateSlot", state.language);
      await this.emitOut(state, body, customer);
      return { state, messages: [body] };
    }

    state.state = "confirming";
    state.context.pending = "reattempt";
    state.context.lastAsked = "confirm";
    const body = confirmReattempt(state.language, {
      brand: state.brand,
      date: collected.date,
      slot: collected.slot,
    });
    await this.emitOut(state, body, customer);
    return { state, messages: [body] };
  }

  private async askForReasonInfo(
    state: ConversationSnapshot,
    customer: PiiContext,
  ): Promise<EngineTurn> {
    let body: string;
    if (state.reasonCode === "ADDRESS_ISSUE" || state.context.pending === "address") {
      body = message("addressGreeting", state.language, { brand: state.brand });
    } else if (state.reasonCode === "COD_NOT_READY" || state.context.pending === "prepaid") {
      body = message("askPrepaid", state.language);
    } else {
      body = message("askDateSlot", state.language);
    }
    await this.emitOut(state, body, customer);
    return { state, messages: [body] };
  }

  private async reask(
    state: ConversationSnapshot,
    customer: PiiContext,
  ): Promise<EngineTurn> {
    const pending = state.context.pending;
    if (!pending) return this.askForReasonInfo(state, customer);

    const collected = state.context.collected;
    let body: string;
    if (pending === "reattempt") {
      body =
        collected.date && collected.slot
          ? confirmReattempt(state.language, {
              brand: state.brand,
              date: collected.date,
              slot: collected.slot,
            })
          : message("askDateSlot", state.language);
    } else if (pending === "address") {
      body =
        collected.line1 && collected.landmark && collected.pincode
          ? confirmAddress(state.language, {
              line1: collected.line1,
              landmark: collected.landmark,
              city: collected.city ?? state.city,
              pincode: collected.pincode,
            })
          : message("addressGreeting", state.language, { brand: state.brand });
    } else if (pending === "prepaid") {
      body = message("askPrepaid", state.language);
    } else {
      body = message("confirmRto", state.language);
    }

    await this.emitOut(state, body, customer);
    return { state, messages: [body] };
  }

  private async performWrite(
    state: ConversationSnapshot,
    customer: PiiContext,
  ): Promise<EngineTurn> {
    const pending = state.context.pending;
    const collected = state.context.collected;

    if (!pending) return this.askForReasonInfo(state, customer);

    try {
      if (pending === "reattempt") {
        const { date, slot } = collected;
        if (!date || !slot) return this.collectDeliveryPlaceholder(state, customer);

        const validation = validateReattempt(date, slot, this.now());
        if (!validation.ok) {
          if (validation.error === "BAD_DATE") delete collected.date;
          else delete collected.slot;
          state.state = "collecting";
          state.context.lastAsked = "date_slot";
          await this.emit("validation.failed", { error: validation.error });
          const body = message("invalidDateSlot", state.language);
          await this.emitOut(state, body, customer);
          return { state, messages: [body] };
        }

        await this.emit("tms.write.started", { action: "reattempt" });
        await this.tms.scheduleReattempt(state.awb, {
          date,
          slot,
          note: "NDR rescue: customer confirmed",
        });
        await this.emit("tms.write.succeeded", { action: "reattempt" });

        state.state = "done";
        state.outcome = "reattempt";
        state.needsHuman = false;
        await this.emit("outcome.set", { outcome: "reattempt" });
        const body = reattemptScheduled(state.language, {
          brand: state.brand,
          date,
          slot,
        });
        await this.emitOut(state, body, customer);
        return { state, messages: [body] };
      }

      if (pending === "address") {
        if (!collected.line1 || !collected.landmark || !collected.pincode) {
          return this.askForReasonInfo(state, customer);
        }

        const payload: AddressPayload = {
          line1: collected.line1,
          landmark: collected.landmark,
          city: collected.city ?? state.city,
          pincode: collected.pincode,
        };
        await this.emit("tms.write.started", { action: "address" });
        await this.tms.updateAddress(state.awb, payload);
        await this.emit("tms.write.succeeded", { action: "address" });

        state.state = "done";
        state.outcome = "address_update";
        state.needsHuman = false;
        await this.emit("outcome.set", { outcome: "address_update" });
        const body = message("addressUpdated", state.language);
        await this.emitOut(state, body, customer);
        return { state, messages: [body] };
      }

      if (pending === "prepaid") {
        await this.emit("tms.write.started", { action: "prepaid" });
        await this.tms.switchToPrepaid(state.awb);
        await this.emit("tms.write.succeeded", { action: "prepaid" });

        state.state = "done";
        state.outcome = "prepaid";
        state.needsHuman = false;
        await this.emit("outcome.set", { outcome: "prepaid" });
        const body = message("prepaidDone", state.language);
        await this.emitOut(state, body, customer);
        return { state, messages: [body] };
      }

      await this.emit("tms.write.started", { action: "rto" });
      await this.tms.confirmRto(state.awb, "Customer confirmed cancellation/return");
      await this.emit("tms.write.succeeded", { action: "rto" });

      state.state = "done";
      state.outcome = "rto";
      state.needsHuman = false;
      await this.emit("outcome.set", { outcome: "rto" });
      const body = message("rtoDone", state.language);
      await this.emitOut(state, body, customer);
      return { state, messages: [body] };
    } catch (error) {
      return this.handleWriteError(state, pending, error, customer);
    }
  }

  private async collectDeliveryPlaceholder(
    state: ConversationSnapshot,
    customer: PiiContext,
  ): Promise<EngineTurn> {
    state.state = "collecting";
    state.context.lastAsked = "date_slot";
    const body = message("askDateSlot", state.language);
    await this.emitOut(state, body, customer);
    return { state, messages: [body] };
  }

  private async handleWriteError(
    state: ConversationSnapshot,
    action: PendingAction,
    error: unknown,
    customer: PiiContext,
  ): Promise<EngineTurn> {
    const code = error instanceof TmsValidationError ? error.code : undefined;
    await this.emit("tms.write.failed", {
      action,
      message: errorMessage(error),
      ...(code ? { code } : {}),
    });

    if (error instanceof TmsValidationError) {
      if (action === "address" && error.code === "BAD_PINCODE") {
        state.state = "collecting";
        state.context.pending = "address";
        state.context.lastAsked = "pincode";
        delete state.context.collected.pincode;
        const body = message("pincodeInvalid", state.language);
        await this.emitOut(state, body, customer);
        return { state, messages: [body] };
      }

      if (
        action === "reattempt" &&
        (error.code === "BAD_DATE" || error.code === "BAD_SLOT")
      ) {
        state.state = "collecting";
        state.context.pending = "reattempt";
        state.context.lastAsked = "date_slot";
        if (error.code === "BAD_DATE") delete state.context.collected.date;
        else delete state.context.collected.slot;
        const body = message("invalidDateSlot", state.language);
        await this.emitOut(state, body, customer);
        return { state, messages: [body] };
      }
    }

    if (error instanceof TmsError || error instanceof Error) {
      state.state = "needs_human";
      state.needsHuman = true;
      state.outcome = null;
      const body = message("genericError", state.language);
      await this.emitOut(state, body, customer);
      return { state, messages: [body] };
    }

    state.state = "needs_human";
    state.needsHuman = true;
    const body = message("genericError", state.language);
    await this.emitOut(state, body, customer);
    return { state, messages: [body] };
  }
}
