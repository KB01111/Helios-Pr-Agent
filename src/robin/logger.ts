/**
 * Lightweight Cloudflare Workers-compatible replacement for `@actions/core`.
 */
export function info(message: string): void {
  console.info(message);
}

export function warning(message: string): void {
  console.warn(message);
}

export function error(message: string): void {
  console.error(message);
}

export function debug(message: string): void {
  console.debug(message);
}
