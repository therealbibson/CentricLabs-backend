/**
 * Notifications — in-app records + email, for the buyer and the admin.
 *
 * Every event that matters to either side is recorded once (MongoDB when
 * connected, otherwise the in-memory store) and, when an email address
 * exists for the recipient, emailed via Brevo's transactional API with a
 * plain fetch — no SDK, same pattern as the payment providers.
 *
 * Email must NEVER break checkout: every send is wrapped, a missing
 * BREVO_API_KEY simply skips email (the in-app record still lands), and
 * a failed send is logged, not thrown.
 *
 * Recipients:
 * - Buyer: the email on the order (skipped when the order has none).
 *   In-app only when the order belongs to a registered customer
 *   (customerId); guests have nowhere to show it, so they get email
 *   only — recording a notification nobody can ever read would just
 *   pile up.
 * - Admin: every user with role "admin" in the database (see
 *   getAdminCustomers in components/customers.js) — in-app on the admin
 *   feed, plus an email to each admin's account email. If nobody is an
 *   admin yet, the in-app record still lands and the missing mail is
 *   logged, never thrown.
 */
const { isDbConnected } = require("../config/db");
const NotificationModel = require("../models/Notification");
const { getAdminCustomers } = require("./customers");
const { store, newId } = require("../utils/store");

const BREVO_API = "https://api.brevo.com/v3/smtp/email";

function brevoKey() {
  return process.env.BREVO_API_KEY || "";
}

function senderEmail() {
  return process.env.BREVO_SENDER_EMAIL || "uabeeb3@gmail.com";
}

function isEmailConfigured() {
  return Boolean(brevoKey());
}

function toNotification(d) {
  return {
    id: d.notificationId,
    audience: d.audience,
    type: d.type,
    title: d.title,
    message: d.message,
    orderId: d.orderId,
    read: d.read,
    createdAt: d.createdAt.toISOString(),
  };
}

async function recordNotification({ audience, type, title, message, orderId }) {
  const record = {
    id: newId("NT"),
    audience,
    type,
    title,
    message,
    orderId: orderId || undefined,
    read: false,
    createdAt: new Date().toISOString(),
  };
  if (isDbConnected()) {
    await NotificationModel.create({
      notificationId: record.id,
      audience: record.audience,
      type: record.type,
      title: record.title,
      message: record.message,
      orderId: record.orderId,
      read: false,
    });
  } else {
    store.notifications.push(record);
  }
  return record;
}

async function getNotifications(audience) {
  if (isDbConnected()) {
    const docs = await NotificationModel.find({ audience })
      .sort({ createdAt: -1 })
      .lean();
    return docs.map(toNotification);
  }
  return [...store.notifications]
    .filter((n) => n.audience === audience)
    .reverse();
}

async function markNotificationRead(id, audience) {
  if (isDbConnected()) {
    const updated = await NotificationModel.findOneAndUpdate(
      { notificationId: id, audience },
      { read: true },
      { new: true }
    ).lean();
    return updated ? toNotification(updated) : null;
  }
  const note = store.notifications.find(
    (n) => n.id === id && n.audience === audience
  );
  if (!note) return null;
  note.read = true;
  return { ...note };
}

async function unreadCount(audience) {
  if (isDbConnected()) {
    return NotificationModel.countDocuments({ audience, read: false });
  }
  return store.notifications.filter(
    (n) => n.audience === audience && !n.read
  ).length;
}

// One email via Brevo. Returns { sent: true } or { sent: false, reason }.
// Never throws — callers must not fail a checkout over a failed email.
async function sendEmail({ to, subject, text }) {
  if (!isEmailConfigured()) {
    return { sent: false, reason: "Brevo is not configured" };
  }
  try {
    const res = await fetch(BREVO_API, {
      method: "POST",
      headers: {
        "api-key": brevoKey(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        sender: { email: senderEmail(), name: "CentricLabs" },
        to: [{ email: to }],
        subject,
        textContent: text,
      }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      // eslint-disable-next-line no-console
      console.error(`Brevo email to ${to} failed (${res.status}): ${detail}`);
      return { sent: false, reason: `Brevo answered ${res.status}` };
    }
    return { sent: true };
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(`Brevo email to ${to} failed: ${err.message}`);
    return { sent: false, reason: err.message };
  }
}

function naira(n) {
  return `₦${Number(n).toLocaleString("en-NG")}`;
}

// Record the in-app notification and email the recipient, when an email
// address is known. `email` is the recipient's address (undefined skips
// email); `audience` is "admin" or a customer id.
async function notify({ audience, email, type, title, message, orderId }) {
  const record = await recordNotification({
    audience,
    type,
    title,
    message,
    orderId,
  });
  if (email) {
    await sendEmail({ to: email, subject: title, text: message });
  }
  return record;
}

function buyerAudience(order) {
  return order.customerId || null;
}

function buyerEmail(order) {
  return order.customer?.email || null;
}

// Admin side of an event: one in-app record on the admin feed, plus an
// email to EVERY admin user's account email. No admin users yet → the
// record still lands and the missing mail is logged, never thrown.
async function notifyAdmin({ type, title, message, orderId }) {
  await recordNotification({
    audience: "admin",
    type,
    title,
    message,
    orderId,
  });
  const admins = await getAdminCustomers();
  const emails = admins.map((a) => a.email).filter(Boolean);
  if (emails.length === 0) {
    // eslint-disable-next-line no-console
    console.error(
      "No admin users — admin email skipped. Promote one with: npm run make-admin -- you@example.com"
    );
    return;
  }
  for (const email of emails) {
    await sendEmail({ to: email, subject: title, text: message });
  }
}

// Buyer side of an event. Registered customers get the in-app record
// (shown in My Account) plus email when an address is on file; guests
// get email only.
async function notifyBuyer(order, { type, title, message }) {
  const audience = buyerAudience(order);
  const email = buyerEmail(order);
  if (audience) {
    await notify({ audience, email, type, title, message, orderId: order.id });
  } else if (email) {
    await sendEmail({ to: email, subject: title, text: message });
  }
}

async function notifyOrderPlaced(order) {
  const total = naira(order.total);
  await notifyAdmin({
    type: "order_placed",
    title: `New order ${order.id} — ${total}`,
    message:
      `${order.customer.name} placed an order for ${total} ` +
      `(${order.paymentMethod}). Order ${order.id}.`,
    orderId: order.id,
  });
  await notifyBuyer(order, {
    type: "order_placed",
    title: `Order received — ${order.id}`,
    message:
      `Thanks, ${order.customer.name}. Your order ${order.id} for ${total} ` +
      `is received (${order.paymentMethod}). ` +
      (order.paymentMethod === "Bank transfer"
        ? "Transfer the total to the account shown at checkout, using your order reference, and tap \"I have transferred\" so we can confirm it."
        : "We will call you to confirm delivery."),
  });
}

async function notifyPaymentConfirmed(order) {
  const total = naira(order.total);
  await notifyAdmin({
    type: "payment_confirmed",
    title: `Payment confirmed — ${order.id} (${total})`,
    message:
      `${order.paymentMethod} payment of ${total} confirmed for order ` +
      `${order.id} (${order.customer.name}).`,
    orderId: order.id,
  });
  await notifyBuyer(order, {
    type: "payment_confirmed",
    title: `Payment confirmed — ${order.id}`,
    message:
      `Your payment of ${total} for order ${order.id} is confirmed. ` +
      `We will call you to confirm delivery.`,
  });
}

async function notifyPaymentFailed(order, reason) {
  const total = naira(order.total);
  await notifyAdmin({
    type: "payment_failed",
    title: `Payment not completed — ${order.id}`,
    message:
      `${order.customer.name} did not complete the ${order.paymentMethod} ` +
      `payment of ${total} for order ${order.id} (${reason}). ` +
      `No money was taken; the order was cancelled.`,
    orderId: order.id,
  });
  await notifyBuyer(order, {
    type: "payment_failed",
    title: `Payment not completed — ${order.id}`,
    message:
      `Your ${order.paymentMethod} payment of ${total} for order ` +
      `${order.id} was not completed (${reason}). No money was taken ` +
      `and the order was cancelled — your cart is saved, so you can ` +
      `try again or choose another payment method.`,
  });
}

async function notifyTransferClaimed(order) {
  const total = naira(order.total);
  await notifyAdmin({
    type: "transfer_claimed",
    title: `Transfer claimed — ${order.id} (${total})`,
    message:
      `${order.customer.name} says they transferred ${total} for order ` +
      `${order.id}` +
      (order.transferReference
        ? ` (reference: ${order.transferReference})`
        : "") +
      `. Check the bank account, then mark the order paid in the admin dashboard.`,
    orderId: order.id,
  });
  await notifyBuyer(order, {
    type: "transfer_claimed",
    title: `Transfer noted — ${order.id}`,
    message:
      `Thanks — we noted your transfer of ${total} for order ${order.id}. ` +
      `We will confirm it once the money arrives.`,
  });
}

async function notifyMarkedPaid(order) {
  await notifyBuyer(order, {
    type: "payment_confirmed",
    title: `Payment confirmed — ${order.id}`,
    message:
      `Your payment of ${naira(order.total)} for order ${order.id} is ` +
      `confirmed. We will call you to confirm delivery.`,
  });
}

async function notifyStatusChanged(order) {
  const labels = {
    confirmed: "confirmed — we are preparing it",
    shipped: "on its way",
    delivered: "delivered",
    cancelled: "cancelled",
  };
  const label = labels[order.status] ?? order.status;
  await notifyBuyer(order, {
    type: "order_status",
    title: `Order ${order.id} — ${label}`,
    message:
      `Your order ${order.id} (${naira(order.total)}) is now ${label}.`,
  });
}

module.exports = {
  isEmailConfigured,
  getNotifications,
  markNotificationRead,
  unreadCount,
  sendEmail,
  notifyOrderPlaced,
  notifyPaymentConfirmed,
  notifyPaymentFailed,
  notifyTransferClaimed,
  notifyMarkedPaid,
  notifyStatusChanged,
};
