/* nnitpay-connect-v1 */
// One place that gives the Stripe client. The key stays on the server (STRIPE_SECRET_KEY); nobody pastes it anywhere.
let injected = null;
let cached = null;
export function setStripe(client) { injected = client; }
export async function getStripe() {
  if (injected) return injected;
  if (cached) return cached;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  const mod = await import("stripe");
  const Stripe = mod.default || mod;
  cached = new Stripe(key);
  return cached;
}
export const baseUrl = () => (process.env.PAY_PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? "https://" + process.env.RAILWAY_PUBLIC_DOMAIN : "https://nnit-pay-production.up.railway.app")).replace(/\/+$/, "");

// Where Stripe may send the person back to: this server or the NNIT Enterprise web app. Anything else is ignored.
const ALLOWED = () => [baseUrl(), "https://nnit-enterprise-web-production.up.railway.app"].concat(String(process.env.PAY_ALLOWED_RETURN || "").split(",").map(x => x.trim()).filter(Boolean)).map(x => x.replace(/\/+$/, ""));
export function safeReturn(u) {
  try {
    const x = new URL(String(u));
    const origin = x.origin;
    if (x.protocol === "https:" && ALLOWED().includes(origin)) return origin + x.pathname.replace(/\/+$/, "");
  } catch { /* not a link */ }
  return baseUrl();
}
