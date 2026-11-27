/* nnitpay-connect-v1 */
// Stripe Connect: every person or store that wants to RECEIVE money gets its own Stripe account.
// Stripe checks identity and pays out to the bank. NNIT Pay never holds anybody's money.
import express from "express";
import { db } from "./db.js";
import { authenticate } from "./auth.js";
import { getStripe, safeReturn } from "./stripeClient.js";
const router = express.Router();

const COUNTRY = (process.env.PAY_DEFAULT_COUNTRY || "DE").toUpperCase();

// POST /connect/onboard  - start or continue payout setup. Returns a Stripe page address.
router.post("/onboard", authenticate, async (req, res) => {
  try {
    const stripe = await getStripe();
    if (!stripe) return res.status(503).json({ error: "Payments are not connected on the server" });
    const user = db.users.find(u => u.id === req.userId);
    if (!user) return res.status(404).json({ error: "User not found" });
    const kind = req.body && req.body.kind === "store" ? "store" : "person";
    if (!user.stripeAccountId) {
      const acct = await stripe.accounts.create({
        type: "express", country: COUNTRY, email: user.email,
        capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
        metadata: { nnitUserId: user.id, kind }
      });
      user.stripeAccountId = acct.id;
      user.accountKind = kind;
    }
    const back = safeReturn(req.body && req.body.returnUrl);
    const link = await stripe.accountLinks.create({
      account: user.stripeAccountId, type: "account_onboarding",
      refresh_url: back + "?connect=refresh", return_url: back + "?connect=done"
    });
    res.json({ url: link.url, accountKind: user.accountKind || "person" });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /connect/status  - can this user receive money yet?
router.get("/status", authenticate, async (req, res) => {
  try {
    const user = db.users.find(u => u.id === req.userId);
    if (!user) return res.status(404).json({ error: "User not found" });
    if (!user.stripeAccountId) return res.json({ setUp: false, canReceive: false, accountKind: null });
    const stripe = await getStripe();
    if (!stripe) return res.status(503).json({ error: "Payments are not connected on the server" });
    const a = await stripe.accounts.retrieve(user.stripeAccountId);
    res.json({ setUp: true, canReceive: !!(a.charges_enabled && a.payouts_enabled), detailsSubmitted: !!a.details_submitted, accountKind: user.accountKind || "person" });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

export default router;
