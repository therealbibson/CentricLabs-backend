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
    customerId: d.customerId,
    status: d.status,
    createdAt: d.createdAt.toISOString(),
  };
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
  return order;
}

// Create an order for an ONLINE payment, re-priced from the server's own
// catalogue. The client only sends product ids + quantities — names and
// prices are looked up here, so a tampered checkout can never change what
// is actually charged. Throws an Error with a `status` of 400 for a bad
// cart (unknown product id, bad quantity).
async function createOnlineOrder({ customer, items, paymentMethod, paymentReference, customerId }) {
  const { getProductById } = require("./products");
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
async function markOrderPaid(id) {
  if (isDbConnected()) {
    const doc = await OrderModel.findOne({ orderId: id }).lean();
    if (!doc) return null;
    if (doc.paymentStatus === "paid") return toOrder(doc);
    const update = { paymentStatus: "paid" };
    if (doc.status === "pending") update.status = "confirmed";
    const updated = await OrderModel.findOneAndUpdate(
      { orderId: id },
      update,
      { new: true }
    ).lean();
    return updated ? toOrder(updated) : null;
  }
  const order = store.orders.find((o) => o.id === id);
  if (!order) return null;
  if (order.paymentStatus === "paid") return { ...order };
  order.paymentStatus = "paid";
  if (order.status === "pending") order.status = "confirmed";
  return { ...order };
}

async function updateOrderStatus(id, status) {
  if (isDbConnected()) {
    const doc = await OrderModel.findOneAndUpdate(
      { orderId: id },
      { status },
      { new: true }
    ).lean();
    return doc ? { id: doc.orderId, status: doc.status } : null;
  }
  const order = store.orders.find((o) => o.id === id);
  if (!order) return null;
  order.status = status;
  return { id: order.id, status: order.status };
}

module.exports = {
  ORDER_STATUSES,
  getOrders,
  createOrder,
  createOnlineOrder,
  getOrderByReference,
  markOrderPaid,
  updateOrderStatus,
};
