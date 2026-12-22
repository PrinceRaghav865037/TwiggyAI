// One error type for every layer. REST maps `status`; MCP returns {isError:true, code, message}.

export type ErrorCode =
  | "UNAUTHENTICATED"
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "CONFLICT"
  | "GUARDRAIL_VIOLATION" // diet / allergen
  | "BUDGET_EXCEEDED"
  | "RESTAURANT_CLOSED"
  | "CART_EMPTY"
  | "CART_INVALID"
  | "CART_RESTAURANT_CONFLICT"
  | "CONFIRMATION_REQUIRED"
  | "CONFIRMATION_INVALID"
  | "CONFIRMATION_EXPIRED"
  | "CONFIRMATION_USED"
  | "CONFIRMATION_STALE" // cart changed after preview
  | "ACKNOWLEDGEMENT_REQUIRED" // >₹2000 or over budget
  | "ORDER_NOT_CANCELLABLE"
  | "SERVICE_UNAVAILABLE" // e.g. LLM provider not configured
  | "INTERNAL";

const STATUS: Record<ErrorCode, number> = {
  UNAUTHENTICATED: 401, INVALID_INPUT: 400, NOT_FOUND: 404, CONFLICT: 409,
  GUARDRAIL_VIOLATION: 422, BUDGET_EXCEEDED: 422, RESTAURANT_CLOSED: 422, CART_EMPTY: 422,
  CART_INVALID: 422, CART_RESTAURANT_CONFLICT: 409, CONFIRMATION_REQUIRED: 422,
  CONFIRMATION_INVALID: 422, CONFIRMATION_EXPIRED: 422, CONFIRMATION_USED: 409,
  CONFIRMATION_STALE: 409, ACKNOWLEDGEMENT_REQUIRED: 422, ORDER_NOT_CANCELLABLE: 409, SERVICE_UNAVAILABLE: 503, INTERNAL: 500,
};

export class AppError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.status = STATUS[code];
  }
}
