/**
 * Online payments — Paystack and Flutterwave, via their REST APIs.
 *
 * No payment SDK is installed: Node 18+ ships a global fetch, which is
 * all these calls need. Secrets live only in env vars and are never
 * logged or sent to the frontend.
 *
 * Flow: initialize() creates the order (re-priced from the server's own
 * catalogue — the client-sent total is never trusted for a real charge)
 * and asks the provider for a payment page; verify() is called when the
 * provider redirects the customer back, and only marks the order paid
 * when the provider itself says the payment succeeded AND the amount and
 * currency match the order exactly.
 *
 * There are no webhooks in this pass: verification-on-return covers the
 * normal flow. A webhook is the robust follow-up for payments that
 * complete after the customer closes the tab.
 */
const {
  createOnlineOrder,
  getOrderByReference,
  markOrderPaid,
  cancelOrder,
} = require("./orders");
const {
  notifyPaymentConfirmed,
  notifyPaymentFailed,
} = require("./notifications");

const PAYSTACK_BASE = "https://api.paystack.co";
const FLUTTERWAVE_BASE = "https://api.flutterwave.com";

function frontendUrl() {
  return (process.env.FRONTEND_URL || "http://localhost:3000").replace(
    /\/$/,
    ""
  );
}

function paystackSecret() {
  return process.env.PAYSTACK_SECRET_KEY || "";
}

function flutterwaveSecret() {
  return process.env.FLUTTERWAVE_SECRET_KEY || "";
}

function isPaystackConfigured() {
  return Boolean(paystackSecret());
}

function isFlutterwaveConfigured() {
  return Boolean(flutterwaveSecret());
}

function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

function newReference() {
  return `CL-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

function validateCheckoutBody(body) {
  const { customer, items } = body ?? {};
  if (
    !customer?.name ||
    !customer?.phone ||
    !customer?.address ||
    !Array.isArray(items) ||
    items.length === 0
  ) {
    throw badRequest(
      "Invalid order. Send customer { name, phone, address } and a non-empty items array."
    );
  }
  for (const it of items) {
    if (!it?.id || !Number.isInteger(Number(it.qty)) || Number(it.qty) < 1) {
      throw badRequest("Each item needs an id and a quantity of at least 1.");
    }
  }
  return {
    customer,
    items: items.map((it) => ({ id: String(it.id), qty: Number(it.qty) })),
  };
}

function requireEmail(customer) {
  if (!customer.email || !String(customer.email).includes("@")) {
    throw badRequest(
      "An email address is required for online payment — the provider sends the receipt there."
    );
  }
}

async function providerJson(res) {
  return res.json().catch(() => ({}));
}

// The provider answered but refused the request (bad key, bad payload…).
// Surface its message with context instead of a bare 500 — a wrong key
// is a configuration problem, not a server crash.
function providerRefused(providerName, keyEnvVar, data) {
  const detail = data?.message ? ` (${data.message})` : "";
  const err = new Error(
    `${providerName} could not start this payment${detail} — check ${keyEnvVar} in the backend .env file.`
  );
  err.status = 502;
  return err;
}

// Call a provider. A transport failure (no network, DNS, TLS) must be a
// clear "could not reach the provider" error, never a bare 500 — the
// customer needs to know the payment simply did not start.
async function providerFetch(providerName, url, init) {
  let res;
  try {
    res = await fetch(url, init);
  } catch {
    const err = new Error(
      `Could not reach ${providerName} — check the server's internet connection and try again.`
    );
    err.status = 502;
    throw err;
  }
  return res;
}

// ---------------- Paystack ----------------

async function initializePaystack(body, customerId) {
  const { customer, items } = validateCheckoutBody(body);
  requireEmail(customer);
  const reference = newReference();
  // Re-priced from the catalogue inside createOnlineOrder.
  const order = await createOnlineOrder({
    customer,
    items,
    paymentMethod: "Paystack (online)",
    paymentReference: reference,
    customerId,
  });
  try {
    const res = await providerFetch(
      "Paystack",
      `${PAYSTACK_BASE}/transaction/initialize`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${paystackSecret()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: customer.email,
          amount: order.total * 100, // Paystack takes kobo
          reference,
          callback_url: `${frontendUrl()}/checkout?provider=paystack&reference=${reference}`,
        }),
      }
    );
    const data = await providerJson(res);
    if (!res.ok || !data.status || !data.data?.authorization_url) {
      throw providerRefused("Paystack", "PAYSTACK_SECRET_KEY", data);
    }
    return {
      authorization_url: data.data.authorization_url,
      reference,
      orderId: order.id,
    };
  } catch (err) {
    // The payment never started — cancel the order so its stock is
    // released and the customer can retry with a fresh order.
    await cancelOrder(order.id).catch(() => {});
    throw err;
  }
}

async function verifyPaystack(reference) {
  if (!reference) throw badRequest("Missing payment reference.");
  const order = await getOrderByReference(String(reference));
  if (!order) {
    const err = new Error("No order found for this payment reference.");
    err.status = 404;
    throw err;
  }
  const res = await providerFetch(
    "Paystack",
    `${PAYSTACK_BASE}/transaction/verify/${encodeURIComponent(reference)}`,
    { headers: { Authorization: `Bearer ${paystackSecret()}` } }
  );
  const data = await providerJson(res);
  if (!res.ok || !data.status) {
    return {
      paid: false,
      order,
      message:
        data.message || "Paystack could not verify this payment — try again.",
    };
  }
  const tx = data.data;
  if (tx.status !== "success") {
    // Terminal failure (abandoned / failed): the customer walked away
    // and no money was taken. Cancel the order so it stops sitting in
    // the admin list and My Account looking like a real order, and tell
    // both sides. Any other status is not terminal — leave the order
    // alone (the payment may still be in flight).
    if (["abandoned", "failed"].includes(tx.status)) {
      const cancelled = await cancelOrder(order.id);
      const done = cancelled ?? order;
      // Notify only if this verification actually cancelled the order —
      // a second verification of the same failed payment must not
      // notify twice.
      if (cancelled) await notifyPaymentFailed(done, tx.status);
      return {
        paid: false,
        cancelled: true,
        order: done,
        message: `This payment was ${tx.status} — no money was taken for this order. The order was cancelled; your cart is saved.`,
      };
    }
    return {
      paid: false,
      order,
      message: `This payment is ${tx.status} — no money was taken for this order.`,
    };
  }
  // Amount and currency must match the order exactly, or the payment is
  // not honoured — a tampered callback can never mark an order paid.
  if (tx.amount !== order.total * 100 || tx.currency !== "NGN") {
    return {
      paid: false,
      order,
      message:
        "The amount Paystack reports does not match this order — payment not marked as paid.",
    };
  }
  const { order: paidOrder, alreadyPaid } = await markOrderPaid(order.id);
  // Notify only on the actual unpaid -> paid transition: a second
  // verification of the same payment (e.g. the customer refreshing the
  // return page) must not send the notification again.
  if (!alreadyPaid) await notifyPaymentConfirmed(paidOrder);
  return { paid: true, order: paidOrder };
}

// ---------------- Flutterwave ----------------

async function initializeFlutterwave(body, customerId) {
  const { customer, items } = validateCheckoutBody(body);
  requireEmail(customer);
  const reference = newReference();
  const order = await createOnlineOrder({
    customer,
    items,
    paymentMethod: "Flutterwave (online)",
    paymentReference: reference,
    customerId,
  });
  try {
    const res = await providerFetch(
      "Flutterwave",
      `${FLUTTERWAVE_BASE}/v3/payments`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${flutterwaveSecret()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          tx_ref: reference,
          amount: order.total,
          currency: "NGN",
          redirect_url: `${frontendUrl()}/checkout?provider=flutterwave&reference=${reference}`,
          customer: {
            email: customer.email,
            name: customer.name,
            phonenumber: customer.phone,
          },
          customizations: {
            title: "CentricLabs",
            description: `Payment for order ${order.id}`,
          },
        }),
      }
    );
    const data = await providerJson(res);
    if (!res.ok || data.status !== "success" || !data.data?.link) {
      throw providerRefused("Flutterwave", "FLUTTERWAVE_SECRET_KEY", data);
    }
    return {
      authorization_url: data.data.link,
      reference,
      orderId: order.id,
    };
  } catch (err) {
    // The payment never started — cancel the order so its stock is
    // released and the customer can retry with a fresh order.
    await cancelOrder(order.id).catch(() => {});
    throw err;
  }
}

async function verifyFlutterwave({ reference, transaction_id }) {
  if (!reference) throw badRequest("Missing payment reference.");
  const order = await getOrderByReference(String(reference));
  if (!order) {
    const err = new Error("No order found for this payment reference.");
    err.status = 404;
    throw err;
  }
  let tx = null;
  if (transaction_id) {
    // Flutterwave redirects back with transaction_id — verify that
    // transaction directly.
    const res = await providerFetch(
      "Flutterwave",
      `${FLUTTERWAVE_BASE}/v3/transactions/${encodeURIComponent(
        transaction_id
      )}/verify`,
      { headers: { Authorization: `Bearer ${flutterwaveSecret()}` } }
    );
    const data = await providerJson(res);
    if (!res.ok || data.status !== "success") {
      return {
        paid: false,
        order,
        message:
          data.message ||
          "Flutterwave could not verify this payment — try again.",
      };
    }
    tx = data.data;
  } else {
    // No transaction id (e.g. the customer closed the tab) — look the
    // payment up by our tx_ref instead.
    const res = await providerFetch(
      "Flutterwave",
      `${FLUTTERWAVE_BASE}/v3/transactions?tx_ref=${encodeURIComponent(
        reference
      )}`,
      { headers: { Authorization: `Bearer ${flutterwaveSecret()}` } }
    );
    const data = await providerJson(res);
    tx = data?.data?.[0] ?? null;
    if (!tx) {
      return {
        paid: false,
        order,
        message: "Flutterwave has no record of this payment yet.",
      };
    }
  }
  if (tx.tx_ref !== reference) {
    return {
      paid: false,
      order,
      message: "This payment does not belong to this order.",
    };
  }
  if (tx.status !== "successful") {
    // Terminal failure (cancelled / failed): the customer walked away
    // and no money was taken. Cancel the order so it stops sitting in
    // the admin list and My Account looking like a real order, and tell
    // both sides. Any other status (e.g. pending) is not terminal —
    // leave the order alone (the payment may still complete).
    if (["cancelled", "failed"].includes(tx.status)) {
      const cancelled = await cancelOrder(order.id);
      const done = cancelled ?? order;
      // Notify only if this verification actually cancelled the order —
      // a second verification of the same failed payment must not
      // notify twice.
      if (cancelled) await notifyPaymentFailed(done, tx.status);
      return {
        paid: false,
        cancelled: true,
        order: done,
        message: `This payment was ${tx.status} — no money was taken for this order. The order was cancelled; your cart is saved.`,
      };
    }
    return {
      paid: false,
      order,
      message: `This payment is ${tx.status} — no money was taken for this order.`,
    };
  }
  if (Number(tx.amount) !== order.total || tx.currency !== "NGN") {
    return {
      paid: false,
      order,
      message:
        "The amount Flutterwave reports does not match this order — payment not marked as paid.",
    };
  }
  const { order: paidOrder, alreadyPaid } = await markOrderPaid(order.id);
  // Notify only on the actual unpaid -> paid transition: a second
  // verification of the same payment (e.g. the customer refreshing the
  // return page) must not send the notification again.
  if (!alreadyPaid) await notifyPaymentConfirmed(paidOrder);
  return { paid: true, order: paidOrder };
}

module.exports = {
  isPaystackConfigured,
  isFlutterwaveConfigured,
  initializePaystack,
  verifyPaystack,
  initializeFlutterwave,
  verifyFlutterwave,
};
