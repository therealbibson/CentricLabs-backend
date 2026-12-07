/**
 * Orders — business logic / data access.
 * MongoDB when connected, otherwise the in-memory store (utils/store.js).
 * Orders live only while the server is running when MongoDB is not
 * connected.
 */
const { isDbConnected } = require("../config/db");
const OrderModel = require("../models/Order");
const { store, newId } = require("../utils/store");

const ORDER_STATUSES = [
  "pending",
  "confirmed",
  "shipped",
  "delivered",
  "cancelled",
];

function toOrder(d) {
  return {
    id: d.orderId,
    customer: d.customer,
    items: d.items,
    total: d.total,
    paymentMethod: d.paymentMethod,
    paymentStatus: d.paymentStatus ?? "unpaid",
    paymentReference: d.paymentReference,
    transferClaimedAt: d.transferClaimedAt
      ? new Date(d.transferClaimedAt).toISOString()
      : undefined,
    transferReference: d.transferReference,
    customerId: d.customerId,
    status: d.status,
    createdAt: d.createdAt.toISOString(),
  };
}

async function getOrderById(id) {
  if (isDbConnected()) {
    const doc = await OrderModel.findOne({ orderId: id }).lean();
    return doc ? toOrder(doc) : null;
  }
  const order = store.orders.find((o) => o.id === id);
  return order ? { ...order } : null;
}

async function getOrders() {
  if (isDbConnected()) {
    const docs = await OrderModel.find().sort({ createdAt: -1 }).lean();
    return docs.map(toOrder);
  }
  return [...store.orders].reverse();
}

async function createOrder({ customer, items, paymentMethod, customerId }) {
  const total = items.reduce(
    (sum, it) => sum + Number(it.price || 0) * Number(it.qty || 1),
    0
  );
  const order = {
    id: newId("CL"),
    customer: {
      name: String(customer.name),
      phone: String(customer.phone),
      email: customer.email ? String(customer.email) : undefined,
      address: String(customer.address),
    },
    items: items.map((it) => ({
      id: String(it.id),
      name: String(it.name),
      price: Number(it.price),
      qty: Number(it.qty || 1),
    })),
    total,
    paymentMethod: paymentMethod ? String(paymentMethod) : "Pay on delivery",
    paymentStatus: "unpaid",
    paymentReference: undefined,
    customerId: customerId ? String(customerId) : undefined,
    status: "pending",
    createdAt: new Date().toISOString(),
  };
  // Take the stock now — the order is placed, so the items are no
  // longer for sale. Refuses the whole order (400) when there is not
  // enough left. If the order record itself then fails to save, the
  // stock is put back.
  const { decrementStock, restoreStock } = require("./products");
  await decrementStock(order.items);
  try {
    if (isDbConnected()) {
      await OrderModel.create({
        orderId: order.id,
        customer: order.customer,
        items: order.items,
        total: order.total,
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus,
        customerId: order.customerId,
        status: order.status,
      });
    } else {
      store.orders.push(order);
    }
  } catch (err) {
    await restoreStock(order.items).catch(() => {});
    throw err;
  }
  return order;
}

// Create an order for an ONLINE payment, re-priced from the server's own
// catalogue. The client only sends product ids + quantities — names and
// prices are looked up here, so a tampered checkout can never change what
// is actually charged. Throws an Error with a `status` of 400 for a bad
// cart (unknown product id, bad quantity).
async function createOnlineOrder({ customer, items, paymentMethod, paymentReference, customerId }) {
  const { getProductById, decrementStock, restoreStock } = require("./products");
  const pricedItems = [];
  for (const it of items) {
    const product = await getProductById(String(it.id));
    if (!product) {
      const err = new Error(
        `Unknown product in cart: ${String(it.id)} — it may have been removed from the catalogue.`
      );
      err.status = 400;
      throw err;
    }
    const qty = Number(it.qty || 1);
    if (!Number.isInteger(qty) || qty < 1) {
      const err = new Error(`Invalid quantity for ${product.name}.`);
      err.status = 400;
      throw err;
    }
    pricedItems.push({
      id: product.id,
      name: product.name,
      price: product.price,
      qty,
    });
  }
  const total = pricedItems.reduce((sum, it) => sum + it.price * it.qty, 0);
  const order = {
    id: newId("CL"),
    customer: {
      name: String(customer.name),
      phone: String(customer.phone),
      email: customer.email ? String(customer.email) : undefined,
      address: String(customer.address),
    },
    items: pricedItems,
    total,
    paymentMethod: String(paymentMethod),
    paymentStatus: "unpaid",
    paymentReference: String(paymentReference),
    customerId: customerId ? String(customerId) : undefined,
    status: "pending",
    createdAt: new Date().toISOString(),
  };
  // Take the stock when the payment starts — the order is placed, so
  // the items are reserved while the customer is on the provider's
  // page. If the payment then fails or is abandoned, cancelling the
  // order puts the stock back (see cancelOrder and the stale sweep).
  await decrementStock(order.items);
  try {
    if (isDbConnected()) {
      await OrderModel.create({
        orderId: order.id,
        customer: order.customer,
        items: order.items,
        total: order.total,
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus,
        paymentReference: order.paymentReference,
        customerId: order.customerId,
        status: order.status,
      });
    } else {
      store.orders.push(order);
    }
  } catch (err) {
    await restoreStock(order.items).catch(() => {});
    throw err;
  }
  return order;
}

async function getOrderByReference(paymentReference) {
  if (isDbConnected()) {
    const doc = await OrderModel.findOne({ paymentReference }).lean();
    return doc ? toOrder(doc) : null;
  }
  const order = store.orders.find((o) => o.paymentReference === paymentReference);
  return order ? { ...order } : null;
}

// Mark an order paid after a provider confirms it. Idempotent — verifying
// the same payment twice does not change anything the second time. Only
// moves a still-pending order to confirmed; a cancelled order stays
// cancelled (the money would need a refund, not a silent confirmation).
//
// Returns { order, alreadyPaid }: `alreadyPaid` is true when the order
// was already paid before this call, so callers only send the
// payment-confirmed notification on the actual unpaid -> paid transition
// — a second verification must not notify twice. The MongoDB update is
// conditional on the order still being unpaid, so two verifications
// racing each other still notify only once.
async function markOrderPaid(id) {
  if (isDbConnected()) {
    const doc = await OrderModel.findOne({ orderId: id }).lean();
    if (!doc) return { order: null, alreadyPaid: false };
    if (doc.paymentStatus === "paid")
      return { order: toOrder(doc), alreadyPaid: true };
    const update = { paymentStatus: "paid" };
    if (doc.status === "pending") update.status = "confirmed";
    const updated = await OrderModel.findOneAndUpdate(
      { orderId: id, paymentStatus: { $ne: "paid" } },
      update,
      { new: true }
    ).lean();
    if (!updated) {
      // Lost a race with another verification that just marked it paid.
      const again = await OrderModel.findOne({ orderId: id }).lean();
      return { order: again ? toOrder(again) : null, alreadyPaid: true };
    }
    return { order: toOrder(updated), alreadyPaid: false };
  }
  const order = store.orders.find((o) => o.id === id);
  if (!order) return { order: null, alreadyPaid: false };
  if (order.paymentStatus === "paid")
    return { order: { ...order }, alreadyPaid: true };
  order.paymentStatus = "paid";
  if (order.status === "pending") order.status = "confirmed";
  return { order: { ...order }, alreadyPaid: false };
}

async function updateOrderStatus(id, status) {
  if (isDbConnected()) {
    const before = await OrderModel.findOne({ orderId: id }).lean();
    if (!before) return null;
    const doc = await OrderModel.findOneAndUpdate(
      { orderId: id },
      { status },
      { new: true }
    ).lean();
    // Cancelling gives the stock back — but only while the order was
    // still pending or confirmed. Once it has shipped or been delivered
    // the goods have left the store, so nothing comes back.
    if (
      doc &&
      status === "cancelled" &&
      (before.status === "pending" || before.status === "confirmed")
    ) {
      const { restoreStock } = require("./products");
      await restoreStock(before.items).catch(() => {});
    }
    return doc ? { id: doc.orderId, status: doc.status } : null;
  }
  const order = store.orders.find((o) => o.id === id);
  if (!order) return null;
  const was = order.status;
  order.status = status;
  if (
    status === "cancelled" &&
    (was === "pending" || was === "confirmed")
  ) {
    const { restoreStock } = require("./products");
    await restoreStock(order.items).catch(() => {});
  }
  return { id: order.id, status: order.status };
}

// Delete an order outright — for test orders that never happened:
// no real money, no goods shipped. Removes the record, gives the
// stock back whatever the order's status (unlike cancelling, which
// only restores stock from pending/confirmed), and drops the
// notifications that pointed at it. Admin-only by route, and there
// is deliberately no button for it in the admin UI. Returns the
// deleted order, or null when it does not exist.
async function deleteOrder(id) {
  const { restoreStock } = require("./products");
  const { deleteNotificationsForOrder } = require("./notifications");
  if (isDbConnected()) {
    const doc = await OrderModel.findOne({ orderId: id }).lean();
    if (!doc) return null;
    await OrderModel.deleteOne({ orderId: id });
    await restoreStock(doc.items).catch(() => {});
    await deleteNotificationsForOrder(id).catch(() => {});
    return toOrder(doc);
  }
  const index = store.orders.findIndex((o) => o.id === id);
  if (index === -1) return null;
  const [order] = store.orders.splice(index, 1);
  await restoreStock(order.items).catch(() => {});
  await deleteNotificationsForOrder(id).catch(() => {});
  return { ...order };
}

// Cancel an order that was never paid for — an abandoned online checkout
// or a stale unpaid order. Only ever touches a still-pending, still-unpaid
// order: a paid or already-moving order is never cancelled this way.
// Returns the updated order, or null when nothing was cancelled (order
// missing, or already paid / past pending).
async function cancelOrder(id) {
  const { restoreStock } = require("./products");
  if (isDbConnected()) {
    const doc = await OrderModel.findOne({ orderId: id }).lean();
    if (!doc || doc.status !== "pending" || doc.paymentStatus !== "unpaid") {
      return null;
    }
    const updated = await OrderModel.findOneAndUpdate(
      { orderId: id },
      { status: "cancelled" },
      { new: true }
    ).lean();
    if (updated) {
      // The stock this order was holding goes back on sale.
      await restoreStock(doc.items).catch(() => {});
    }
    return updated ? toOrder(updated) : null;
  }
  const order = store.orders.find((o) => o.id === id);
  if (!order || order.status !== "pending" || order.paymentStatus !== "unpaid") {
    return null;
  }
  order.status = "cancelled";
  await restoreStock(order.items).catch(() => {});
  return { ...order };
}

// Sweep for checkouts that were never orders: online orders whose
// customer walked away without paying (Paystack / Flutterwave still
// pending+unpaid after 24 hours — closing the tab never calls verify,
// so nothing else would ever clear these), and bank-transfer orders
// whose transfer was never claimed in 24 hours (the order is only
// submitted when the buyer taps "I have transferred"). A claimed
// transfer is never swept — the money may be on its way and the admin
// just has not marked it paid yet. Without this the admin list fills
// with checkouts that were never orders. Returns how many were
// cancelled.
async function cancelStaleUnpaidOrders() {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const isStale = (o) =>
    o.paymentStatus === "unpaid" &&
    o.status === "pending" &&
    new Date(o.createdAt) < cutoff &&
    ((o.paymentMethod === "Paystack (online)" ||
      o.paymentMethod === "Flutterwave (online)") ||
      (o.paymentMethod === "Bank transfer" && !o.transferClaimedAt));
  let ids;
  if (isDbConnected()) {
    const stale = await OrderModel.find({
      paymentStatus: "unpaid",
      status: "pending",
      createdAt: { $lt: cutoff },
      $or: [
        { paymentMethod: { $in: ["Paystack (online)", "Flutterwave (online)"] } },
        { paymentMethod: "Bank transfer", transferClaimedAt: { $exists: false } },
      ],
    })
      .select("orderId")
      .lean();
    ids = stale.map((d) => d.orderId);
  } else {
    ids = store.orders.filter(isStale).map((o) => o.id);
  }
  // cancelOrder restores the stock each order was holding.
  let count = 0;
  for (const id of ids) {
    if (await cancelOrder(id)) count += 1;
  }
  return count;
}

// Bank transfer: the buyer taps "I have transferred" on the success
// screen. Records the claim (when + the reference they typed, if any)
// on the order. The order itself stays pending+unpaid — only the admin
// marking it paid (after the money actually arrives) changes that.
// Returns the updated order, or null when the order cannot take a claim.
async function claimTransfer(id, { reference } = {}) {
  if (isDbConnected()) {
    const doc = await OrderModel.findOne({ orderId: id }).lean();
    if (
      !doc ||
      doc.paymentMethod !== "Bank transfer" ||
      doc.status !== "pending" ||
      doc.paymentStatus !== "unpaid" ||
      doc.transferClaimedAt
    ) {
      return null;
    }
    const updated = await OrderModel.findOneAndUpdate(
      { orderId: id },
      {
        transferClaimedAt: new Date(),
        transferReference: reference ? String(reference).slice(0, 100) : undefined,
      },
      { new: true }
    ).lean();
    return updated ? toOrder(updated) : null;
  }
  const order = store.orders.find((o) => o.id === id);
  if (
    !order ||
    order.paymentMethod !== "Bank transfer" ||
    order.status !== "pending" ||
    order.paymentStatus !== "unpaid" ||
    order.transferClaimedAt
  ) {
    return null;
  }
  order.transferClaimedAt = new Date().toISOString();
  if (reference) order.transferReference = String(reference).slice(0, 100);
  return { ...order };
}

module.exports = {
  ORDER_STATUSES,
  getOrders,
  getOrderById,
  createOrder,
  createOnlineOrder,
  getOrderByReference,
  markOrderPaid,
  updateOrderStatus,
  cancelOrder,
  deleteOrder,
  cancelStaleUnpaidOrders,
  claimTransfer,
};
