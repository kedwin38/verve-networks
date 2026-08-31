/** Shared error taxonomy → stable HTTP mapping in the web app. */

export class AppError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly httpStatus: number = 500,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: unknown) {
    super(message, 'VALIDATION_ERROR', 400, details);
  }
}
export class NotFoundError extends AppError {
  constructor(resource: string, id?: string) {
    super(`${resource}${id ? ` ${id}` : ''} not found`, 'NOT_FOUND', 404);
  }
}
export class ConflictError extends AppError {
  constructor(message: string, details?: unknown) {
    super(message, 'CONFLICT', 409, details);
  }
}
export class AuthError extends AppError {
  constructor(message = 'Authentication required') {
    super(message, 'UNAUTHENTICATED', 401);
  }
}
export class ForbiddenError extends AppError {
  constructor(permission?: string) {
    super(
      permission ? `Missing permission: ${permission}` : 'Forbidden',
      'FORBIDDEN',
      403,
    );
  }
}
export class RateLimitError extends AppError {
  constructor(public readonly retryAfterSec: number) {
    super('Too many requests', 'RATE_LIMITED', 429);
  }
}
export class CapabilityError extends AppError {
  constructor(adapter: string, capability: string) {
    super(
      `Adapter "${adapter}" does not support ${capability}; this operation is ` +
      `unavailable on this router model`,
      'CAPABILITY_UNSUPPORTED',
      409,
      { adapter, capability },
    );
  }
}
export class ProviderError extends AppError {
  constructor(message: string, details?: unknown) {
    super(message, 'PROVIDER_ERROR', 502, details);
  }
}
