/** Reads an unverified claim for client renewal scheduling only. */
export function readAccessTokenExpiry(token: string) {
  const payload = token.split('.')[1];
  if (!payload) return 0;
  try {
    const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    return typeof claims?.exp === 'number' && Number.isFinite(claims.exp) ? claims.exp * 1000 : 0;
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof DOMException) return 0;
    throw error;
  }
}
