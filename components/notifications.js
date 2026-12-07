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
 * - Admin: every user with role "admin" or "super_admin" in the database
 *   (see getAdminCustomers in components/customers.js) — in-app on the
 *   admin feed, plus an email to each admin's account email — AND the
 *   store email (STORE_EMAIL, default centurytech.it@gmail.com; see
 *   storeEmail in components/email.js). The store email gets every
 *   admin-side mail regardless of the admins, even when nobody is an
 *   admin yet; an address is mailed once even if it is both an admin
 *   account and the store email.
 */
const { isDbConnected } = require("../config/db");
const NotificationModel = require("../models/Notification");
const { getAdminCustomers } = require("./customers");
const { store, newId } = require("../utils/store");
// The Brevo sender lives in components/email.js (one sender for the
// whole store) — imported here and re-exported so existing importers
// (routes/auth.js, routes/config.js) do not change.
const { isEmailConfigured, sendEmail, storeEmail } = require("./email");
const {
  para,
  detailsTable,
  actionButton,
  accountUrl,
  adminOrdersUrl,
  adminQuotesUrl,
  wrapEmail,
} = require("./emailTemplate");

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

// Mark every unread notification in one audience as read. Returns how
// many were marked, so the caller can clear its own unread count.
async function markAllNotificationsRead(audience) {
  if (isDbConnected()) {
    const result = await NotificationModel.updateMany(
      { audience, read: { $ne: true } },
      { read: true }
    );
    return { read: result.modifiedCount ?? result.nModified ?? 0 };
  }
  let count = 0;
  for (const note of store.notifications) {
    if (note.audience === audience && !note.read) {
      note.read = true;
      count += 1;
    }
  }
  return { read: count };
}

function naira(n) {
  return `₦${Number(n).toLocaleString("en-NG")}`;
}

// Record the in-app notification and email the recipient, when an email
// address is known. `email` is the recipient's address (undefined skips
// email); `audience` is "admin" or a customer id. `html` is the styled
// version of the same message — the in-app record keeps the plain text.
async function notify({ audience, email, type, title, message, orderId, html }) {
  const record = await recordNotification({
    audience,
    type,
    title,
    message,
    orderId,
  });
  if (email) {
    await sendEmail({ to: email, subject: title, text: message, html });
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
// email to EVERY admin user's account email AND to the store email.
// The store email gets every admin-side mail regardless of the admins
// — even when nobody is an admin yet — and an address is mailed once
// even if it is both an admin account and the store email. Email still
// never breaks the request: sendEmail skips silently when Brevo is not
// configured and logs failures instead of throwing.
async function notifyAdmin({ type, title, message, orderId, html }) {
  await recordNotification({
    audience: "admin",
    type,
    title,
    message,
    orderId,
  });
  const admins = await getAdminCustomers();
  const seen = new Set();
  const emails = [...admins.map((a) => a.email), storeEmail()]
    .filter(Boolean)
    .filter((email) => {
      const key = email.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  for (const email of emails) {
    await sendEmail({ to: email, subject: title, text: message, html });
  }
}

// Buyer side of an event. Registered customers get the in-app record
// (shown in My Account) plus email when an address is on file; guests
// get email only.
async function notifyBuyer(order, { type, title, message, html }) {
  const audience = buyerAudience(order);
  const email = buyerEmail(order);
  if (audience) {
    await notify({ audience, email, type, title, message, orderId: order.id, html });
  } else if (email) {
    await sendEmail({ to: email, subject: title, text: message, html });
  }
}

async function notifyOrderPlaced(order) {
  const total = naira(order.total);
  const details = detailsTable([
    ["Order", order.id],
    ["Total", total],
    ["Payment", order.paymentMethod],
  ]);
  const adminMessage =
    `${order.customer.name} placed an order for ${total} ` +
    `(${order.paymentMethod}). Order ${order.id}.`;
  await notifyAdmin({
    type: "order_placed",
    title: `New order ${order.id} — ${total}`,
    message: adminMessage,
    orderId: order.id,
    html: wrapEmail({
      heading: `New order ${order.id}`,
      bodyHtml:
        para(adminMessage) +
        details +
        actionButton("View orders", adminOrdersUrl()),
      bodyText: adminMessage,
    }).html,
  });
  // Bank transfer never reaches here — its order is only submitted
  // once the buyer claims the transfer, and the "transfer claimed"
  // notification is what tells both sides then.
  const buyerMessage =
    `Thanks, ${order.customer.name}. Your order ${order.id} for ${total} ` +
    `is received (${order.paymentMethod}). We will call you to confirm delivery.`;
  await notifyBuyer(order, {
    type: "order_placed",
    title: `Order received — ${order.id}`,
    message: buyerMessage,
    html: wrapEmail({
      heading: "Order received",
      bodyHtml:
        para(buyerMessage) +
        details +
        actionButton("View my account", accountUrl()),
      bodyText: buyerMessage,
    }).html,
  });
}

async function notifyPaymentConfirmed(order) {
  const total = naira(order.total);
  const details = detailsTable([
    ["Order", order.id],
    ["Total", total],
    ["Payment", order.paymentMethod],
  ]);
  const adminMessage =
    `${order.paymentMethod} payment of ${total} confirmed for order ` +
    `${order.id} (${order.customer.name}).`;
  await notifyAdmin({
    type: "payment_confirmed",
    title: `Payment confirmed — ${order.id} (${total})`,
    message: adminMessage,
    orderId: order.id,
    html: wrapEmail({
      heading: "Payment confirmed",
      bodyHtml:
        para(adminMessage) +
        details +
        actionButton("View orders", adminOrdersUrl()),
      bodyText: adminMessage,
    }).html,
  });
  const buyerMessage =
    `Your payment of ${total} for order ${order.id} is confirmed. ` +
    `We will call you to confirm delivery.`;
  await notifyBuyer(order, {
    type: "payment_confirmed",
    title: `Payment confirmed — ${order.id}`,
    message: buyerMessage,
    html: wrapEmail({
      heading: "Payment confirmed",
      bodyHtml:
        para(buyerMessage) +
        details +
        actionButton("View my account", accountUrl()),
      bodyText: buyerMessage,
    }).html,
  });
}

async function notifyPaymentFailed(order, reason) {
  const total = naira(order.total);
  const details = detailsTable([
    ["Order", order.id],
    ["Total", total],
    ["Payment", order.paymentMethod],
  ]);
  const adminMessage =
    `${order.customer.name} did not complete the ${order.paymentMethod} ` +
    `payment of ${total} for order ${order.id} (${reason}). ` +
    `No money was taken; the order was cancelled.`;
  await notifyAdmin({
    type: "payment_failed",
    title: `Payment not completed — ${order.id}`,
    message: adminMessage,
    orderId: order.id,
    html: wrapEmail({
      heading: "Payment not completed",
      bodyHtml:
        para(adminMessage) +
        details +
        actionButton("View orders", adminOrdersUrl()),
      bodyText: adminMessage,
    }).html,
  });
  const buyerMessage =
    `Your ${order.paymentMethod} payment of ${total} for order ` +
    `${order.id} was not completed (${reason}). No money was taken ` +
    `and the order was cancelled — your cart is saved, so you can ` +
    `try again or choose another payment method.`;
  await notifyBuyer(order, {
    type: "payment_failed",
    title: `Payment not completed — ${order.id}`,
    message: buyerMessage,
    html: wrapEmail({
      heading: "Payment not completed",
      bodyHtml:
        para(buyerMessage) +
        details +
        actionButton("View my account", accountUrl()),
      bodyText: buyerMessage,
    }).html,
  });
}

async function notifyTransferClaimed(order) {
  const total = naira(order.total);
  const rows = [
    ["Order", order.id],
    ["Total", total],
  ];
  if (order.transferReference) {
    rows.push(["Reference", order.transferReference]);
  }
  const details = detailsTable(rows);
  const adminMessage =
    `${order.customer.name} says they transferred ${total} for order ` +
    `${order.id}` +
    (order.transferReference
      ? ` (reference: ${order.transferReference})`
      : "") +
    `. Check the bank account, then mark the order paid in the admin dashboard.`;
  await notifyAdmin({
    type: "transfer_claimed",
    title: `Transfer claimed — ${order.id} (${total})`,
    message: adminMessage,
    orderId: order.id,
    html: wrapEmail({
      heading: "Transfer claimed",
      bodyHtml:
        para(adminMessage) +
        details +
        actionButton("View orders", adminOrdersUrl()),
      bodyText: adminMessage,
    }).html,
  });
  const buyerMessage =
    `Thanks — we noted your transfer of ${total} for order ${order.id}. ` +
    `We will confirm it once the money arrives.`;
  await notifyBuyer(order, {
    type: "transfer_claimed",
    title: `Transfer noted — ${order.id}`,
    message: buyerMessage,
    html: wrapEmail({
      heading: "Transfer noted",
      bodyHtml:
        para(buyerMessage) +
        details +
        actionButton("View my account", accountUrl()),
      bodyText: buyerMessage,
    }).html,
  });
}

// A quote request just came in: the admin gets an in-app notification
// on the admin feed plus the admin emails (same as a new order), and
// the buyer gets a receipt by email when they left one. Quotes are
// public — no account — so there is no in-app notification for the
// buyer.
async function notifyQuoteReceived(quote) {
  const { getServices } = require("./services");
  const services = await getServices();
  const service = services.find((s) => s.id === quote.serviceId);
  const serviceName = service ? service.name : quote.serviceId;
  const details = detailsTable([
    ["Quote", quote.id],
    ["Service", serviceName],
    ["Name", quote.name],
    ["Phone", quote.phone],
    ["Email", quote.email || "—"],
  ]);
  const adminMessage =
    `${quote.name} asked for a quote on ${serviceName} (${quote.phone}` +
    (quote.email ? `, ${quote.email}` : "") +
    `). Quote ${quote.id}.`;
  await notifyAdmin({
    type: "quote_received",
    title: `New quote request — ${serviceName}`,
    message: adminMessage,
    html: wrapEmail({
      heading: `New quote request ${quote.id}`,
      bodyHtml:
        para(adminMessage) +
        details +
        para(`What they need: ${quote.details}`) +
        actionButton("View quotes", adminQuotesUrl()),
      bodyText: `${adminMessage} What they need: ${quote.details}`,
    }).html,
  });
  if (quote.email) {
    const buyerMessage =
      `Thanks, ${quote.name}. We received your quote request for ` +
      `${serviceName} (${quote.id}) and will contact you within 1 ` +
      `business day.`;
    await sendEmail({
      to: quote.email,
      subject: `Quote request received — ${quote.id}`,
      text: buyerMessage,
      html: wrapEmail({
        heading: "Quote request received",
        bodyHtml: para(buyerMessage) + details,
        bodyText: buyerMessage,
      }).html,
    });
  }
}

// Drop every notification that pointed at one order — used when an
// order is deleted outright, so the bell never links at a record
// that no longer exists. Returns how many were removed.
async function deleteNotificationsForOrder(orderId) {
  if (isDbConnected()) {
    const result = await NotificationModel.deleteMany({ orderId });
    return { deleted: result.deletedCount ?? 0 };
  }
  let deleted = 0;
  for (let i = store.notifications.length - 1; i >= 0; i--) {
    if (store.notifications[i].orderId === orderId) {
      store.notifications.splice(i, 1);
      deleted += 1;
    }
  }
  return { deleted };
}

async function notifyMarkedPaid(order) {
  const total = naira(order.total);
  const message =
    `Your payment of ${total} for order ${order.id} is ` +
    `confirmed. We will call you to confirm delivery.`;
  await notifyBuyer(order, {
    type: "payment_confirmed",
    title: `Payment confirmed — ${order.id}`,
    message,
    html: wrapEmail({
      heading: "Payment confirmed",
      bodyHtml:
        para(message) +
        detailsTable([
          ["Order", order.id],
          ["Total", total],
          ["Payment", order.paymentMethod],
        ]) +
        actionButton("View my account", accountUrl()),
      bodyText: message,
    }).html,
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
  const message =
    `Your order ${order.id} (${naira(order.total)}) is now ${label}.`;
  await notifyBuyer(order, {
    type: "order_status",
    title: `Order ${order.id} — ${label}`,
    message,
    html: wrapEmail({
      heading: `Order ${order.id} — ${label}`,
      bodyHtml:
        para(message) +
        detailsTable([
          ["Order", order.id],
          ["Total", naira(order.total)],
          ["Status", label],
        ]) +
        actionButton("View my account", accountUrl()),
      bodyText: message,
    }).html,
  });
}

module.exports = {
  isEmailConfigured,
  getNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  unreadCount,
  sendEmail,
  notifyOrderPlaced,
  notifyPaymentConfirmed,
  notifyPaymentFailed,
  notifyTransferClaimed,
  notifyQuoteReceived,
  notifyMarkedPaid,
  notifyStatusChanged,
  deleteNotificationsForOrder,
};
