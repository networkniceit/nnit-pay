/* nnitpay-connect-v1 */
// Real payments through Stripe Checkout. The money goes straight to the receiver's own Stripe account.
// NNIT Pay keeps a 1.5% fee. Nothing here makes up payment results: a payment is "completed" only when Stripe says it was paid.
import express from "express";
import { v4 as uuidv4 } from "uuid";
import { db } from "./db.js";
import { authenticate } from "./auth.js";
import { getStripe, safeReturn } from "./stripeClient.js";
const router = express.Router();

export const FEE_RATE = 0.015;
const MIN_CENTS = 100, MAX_CENTS = 1000000; // 1.00 to 10,000.00
const CURRENCIES = ["eur", "usd", "gbp"];

router.get("/config", (req, res) => {
  res.json({ publishableKey: process.env.STRIPE_PUBLISHABLE_KEY || "not_configured", currency: "eur", feePercent: FEE_RATE * 100 });
});

// Marks one payment as paid or expired from what Stripe says. Safe to call many times.
export async function settleFromSession(session, notify) {
  const txId = session && session.metadata && session.metadata.txId;
  const tx = db.transactions.find(t => t.id === txId);
  if (!tx || tx.status !== "pending") return tx || null;
  if (session.payment_status === "paid") {
    tx.status = "completed"; tx.paidAt = new Date();
    if (typeof notify === "function") { try { notify(tx); } catch { /* the payment stays completed */ } }
  } else if (session.status === "expired") tx.status = "expired";
  return tx;
}

// POST /payment/checkout  { receiverEmail, amount, currency, note }  - pay a person or a store
router.post("/checkout", authenticate, async (req, res) => {
  try {
    const stripe = await getStripe();
    if (!stripe) return res.status(503).json({ error: "Payments are not connected on the server" });
    const { receiverEmail, amount, note } = req.body || {};
    const currency = String((req.body && req.body.currency) || "eur").toLowerCase();
    if (!CURRENCIES.includes(currency)) return res.status(400).json({ error: "Currency not supported yet. Use EUR, USD or GBP" });
    const cents = Math.round(parseFloat(amount) * 100);
    if (!receiverEmail || !Number.isFinite(cents)) return res.status(400).json({ error: "receiverEmail and amount required" });
    if (cents < MIN_CENTS || cents > MAX_CENTS) return res.status(400).json({ error: "Amount must be between 1.00 and 10000.00" });
    const sender = db.users.find(u => u.id === req.userId);
    const receiver = db.users.find(u => String(u.email).toLowerCase() === String(receiverEmail).toLowerCase());
    if (!receiver) return res.status(404).json({ error: "Receiver not found. Ask them to register first." });
    if (sender.id === receiver.id) return res.status(400).json({ error: "Cannot pay yourself" });
    if (!receiver.stripeAccountId) return res.status(409).json({ error: "The receiver has not set up payouts yet" });
    const acct = await stripe.accounts.retrieve(receiver.stripeAccountId);
    if (!acct.charges_enabled) return res.status(409).json({ error: "The receiver has not finished payout setup" });
    const back = safeReturn(req.body && req.body.returnUrl);
    const fee = Math.round(cents * FEE_RATE);
    const txId = uuidv4();
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [{ quantity: 1, price_data: { currency, unit_amount: cents, product_data: { name: "Payment to " + receiver.name + (note ? " - " + String(note).slice(0, 80) : "") } } }],
      payment_intent_data: { application_fee_amount: fee, transfer_data: { destination: receiver.stripeAccountId } },
      customer_email: sender.email,
      metadata: { txId, senderId: sender.id, receiverId: receiver.id },
      success_url: back + "?paid=" + txId,
      cancel_url: back + "?cancelled=" + txId
    });
    const tx = {
      id: txId, senderId: sender.id, senderName: sender.name, senderEmail: sender.email,
      receiverId: receiver.id, receiverName: receiver.name, receiverEmail: receiver.email,
      amount: cents / 100, currency: currency.toUpperCase(), amountInEUR: currency === "eur" ? cents / 100 : null,
      fee: fee / 100, note: note || "", status: "pending", type: "payment", stripeSessionId: session.id, createdAt: new Date()
    };
    db.transactions.push(tx);
    res.json({ url: session.url, transactionId: txId });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /payment/status/:id  - sender or receiver; asks Stripe if still pending (works even if the webhook is late)
router.get("/status/:id", authenticate, async (req, res) => {
  try {
    const tx = db.transactions.find(t => t.id === req.params.id && (t.senderId === req.userId || t.receiverId === req.userId));
    if (!tx) return res.status(404).json({ error: "Payment not found" });
    if (tx.status === "pending" && tx.stripeSessionId) {
      const stripe = await getStripe();
      if (stripe) { const s = await stripe.checkout.sessions.retrieve(tx.stripeSessionId); await settleFromSession(s, notifier); }
    }
    res.json({ id: tx.id, status: tx.status, amount: tx.amount, currency: tx.currency, fee: tx.fee });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

let notifier = null;
export function setNotifier(fn) { notifier = fn; }

// Stripe webhook handler. server.js mounts it BEFORE express.json() so the raw body is kept and the signature can be checked.
export async function webhookHandler(req, res) {
  try {
    const stripe = await getStripe();
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!stripe || !secret) return res.status(503).json({ error: "Webhook not configured" });
    let event;
    try { event = stripe.webhooks.constructEvent(req.body, req.headers["stripe-signature"], secret); }
    catch { return res.status(400).json({ error: "Bad signature" }); }
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.expired" || event.type === "checkout.session.async_payment_succeeded") {
      await settleFromSession(event.data.object, notifier);
    }
    res.json({ received: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
}

export default router;
