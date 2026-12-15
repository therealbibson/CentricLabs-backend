/**
 * Orders — business logic / data access.
 * MongoDB when connected, otherwise the in-memory store (utils/store.js).
 * Orders live only while the server is running when MongoDB is not
 * connected.
 */
const { isDbConnected } = require("../config/db");
const OrderModel = require("../models/Order");
const crypto = require("crypto");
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

function publicOrder(order) {
  if (!order) return null;
  const { accessTokenHash, ...safe } = order;
  return safe;
}

async function getOrderRecordById(id) {
  if (isDbConnected()) {
    const doc = await OrderModel.findOne({ orderId: id }).lean();
    return doc ? { ...toOrder(doc), accessTokenHash: doc.accessTokenHash } : null;
  }
  const order = store.orders.find((o) => o.id === id);
  return order ? { ...order } : null;
}

async function getOrderById(id) {
  return publicOrder(await getOrderRecordById(id));
}

function hashAccessToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function makeAccessToken() {
  const accessToken = crypto.randomBytes(32).toString("base64url");
  return { accessToken, accessTokenHash: hashAccessToken(accessToken) };
}

function verifyOrderAccessToken(order, token) {
  if (!order?.accessTokenHash || !token) return false;
  const expected = Buffer.from(order.accessTokenHash, "hex");
  const actual = Buffer.from(hashAccessToken(token), "hex");
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

async function getOrders() {
  if (isDbConnected()) {
    const docs = await OrderModel.find().sort({ createdAt: -1 }).lean();
    return docs.map(toOrder);
  }
  return [...store.orders].reverse().map(publicOrder);
}

async function priceItems(items) {
  const { getProductById } = require("./products");
  if (!Array.isArray(items) || items.length === 0) {
    const err = new Error("Your cart is empty.");
    err.status = 400;
    throw err;
  }
  const pricedItems = [];
  for (const it of items) {
    const product = await getProductById(String(it?.id ?? ""));
    if (!product) {
      const err = new Error(
        `Unknown product in cart: ${String(it?.id ?? "")} — it may have been removed from the catalogue.`
      );
      err.status = 400;
      throw err;
    }
    const qty = Number(it.qty);
    if (!Number.isInteger(qty) || qty < 1) {
      const err = new Error(`Invalid quantity for ${product.name}.`);
      err.status = 400;
      throw err;
    }
    pricedItems.push({ id: product.id, name: product.name, price: product.price, qty });
  }
  return pricedItems;
}

async function saveNewOrder(order) {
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
        paymentReference: order.paymentReference,
        customerId: order.customerId,
        accessTokenHash: order.accessTokenHash,
        status: order.status,
      });
    } else {
      store.orders.push(order);
    }
  } catch (err) {
    await restoreStock(order.items).catch(() => {});
    throw err;
  }
}

function buildOrder({ customer, items, paymentMethod, paymentReference, customerId }) {
  const { accessToken, accessTokenHash } = makeAccessToken();
  const order = {
    id: newId("CL"),
    customer: {
      name: String(customer.name),
      phone: String(customer.phone),
      email: customer.email ? String(customer.email) : undefined,
      address: String(customer.address),
    },
    items,
    total: items.reduce((sum, it) => sum + it.price * it.qty, 0),
    paymentMethod: paymentMethod ? String(paymentMethod) : "Pay on delivery",
    paymentStatus: "unpaid",
    paymentReference: paymentReference ? String(paymentReference) : undefined,
    customerId: customerId ? String(customerId) : undefined,
    accessTokenHash,
    status: "pending",
    createdAt: new Date().toISOString(),
  };
  return { order, accessToken };
}

// Manual orders (pay on delivery / bank transfer) are re-priced from
// the server catalogue exactly like online payments. Client-sent
// names/prices are ignored, and quantities must be positive integers.
async function createOrder({ customer, items, paymentMethod, customerId }) {
  const pricedItems = await priceItems(items);
  const { order, accessToken } = buildOrder({
    customer,
    items: pricedItems,
    paymentMethod,
    customerId,
  });
  await saveNewOrder(order);
  return { ...publicOrder(order), accessToken };
}

async function createOnlineOrder({ customer, items, paymentMethod, paymentReference, customerId }) {
  const pricedItems = await priceItems(items);
  const { order, accessToken } = buildOrder({
    customer,
    items: pricedItems,
    paymentMethod,
    paymentReference,
    customerId,
  });
  await saveNewOrder(order);
  return { ...publicOrder(order), accessToken };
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
    return { order: publicOrder(order), alreadyPaid: true };
  order.paymentStatus = "paid";
  if (order.status === "pending") order.status = "confirmed";
  return { order: publicOrder(order), alreadyPaid: false };
}

async function updateOrderStatus(id, status) {
  const { restoreStock } = require("./products");
  if (isDbConnected()) {
    const before = await OrderModel.findOne({ orderId: id }).lean();
    if (!before) return null;
    if (before.status === status) return { id, status };
    if (before.status === "cancelled") {
      const err = new Error("A cancelled order cannot be reopened — place a new order instead.");
      err.status = 400;
      throw err;
    }
    const doc = await OrderModel.findOneAndUpdate(
      { orderId: id, status: before.status },
      { status },
      { new: true }
    ).lean();
    if (!doc) return updateOrderStatus(id, status);
    if (
      status === "cancelled" &&
      (before.status === "pending" || before.status === "confirmed")
    ) {
      await restoreStock(before.items).catch(() => {});
    }
    return { id: doc.orderId, status: doc.status };
  }
  const order = store.orders.find((o) => o.id === id);
  if (!order) return null;
  if (order.status === status) return { id: order.id, status };
  if (order.status === "cancelled") {
    const err = new Error("A cancelled order cannot be reopened — place a new order instead.");
    err.status = 400;
    throw err;
  }
  const was = order.status;
  order.status = status;
  if (status === "cancelled" && (was === "pending" || was === "confirmed")) {
    await restoreStock(order.items).catch(() => {});
  }
  return { id: order.id, status: order.status };
}

async function cancelOrder(id) {
  const { restoreStock } = require("./products");
  if (isDbConnected()) {
    const updated = await OrderModel.findOneAndUpdate(
      { orderId: id, status: "pending", paymentStatus: "unpaid" },
      { status: "cancelled" },
      { new: true }
    ).lean();
    if (!updated) return null;
    await restoreStock(updated.items).catch(() => {});
    return toOrder(updated);
  }
  const order = store.orders.find((o) => o.id === id);
  if (!order || order.status !== "pending" || order.paymentStatus !== "unpaid") {
    return null;
  }
  order.status = "cancelled";
  await restoreStock(order.items).catch(() => {});
  return publicOrder(order);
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
  const claim = {
    transferClaimedAt: new Date(),
    transferReference: reference ? String(reference).slice(0, 100) : undefined,
  };
  if (isDbConnected()) {
    const updated = await OrderModel.findOneAndUpdate(
      {
        orderId: id,
        paymentMethod: "Bank transfer",
        status: "pending",
        paymentStatus: "unpaid",
        transferClaimedAt: { $exists: false },
      },
      claim,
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
  order.transferClaimedAt = claim.transferClaimedAt.toISOString();
  if (claim.transferReference) order.transferReference = claim.transferReference;
  return publicOrder(order);
}

module.exports = {
  ORDER_STATUSES,
  getOrders,
  getOrderById,
  getOrderRecordById,
  verifyOrderAccessToken,
  publicOrder,
  createOrder,
  createOnlineOrder,
  getOrderByReference,
  markOrderPaid,
  updateOrderStatus,
  cancelOrder,
  cancelStaleUnpaidOrders,
  claimTransfer,
};
