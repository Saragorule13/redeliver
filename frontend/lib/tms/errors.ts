export class TmsError extends Error {
  readonly status?: number;
  readonly body?: unknown;

  constructor(message: string, status?: number, body?: unknown) {
    super(message);
    this.name = "TmsError";
    this.status = status;
    this.body = body;
  }
}

export class TmsValidationError extends TmsError {
  readonly code: string;

  constructor(code: string, message: string, status = 422, body?: unknown) {
    super(message, status, body);
    this.name = "TmsValidationError";
    this.code = code;
  }
}
