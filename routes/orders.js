const express = require("express");
const { asyncHandler } = require("../middlewares/errorHandler");
const { requireAdmin } = require("../middlewares/adminAuth");
const { optionalCustomer } = require("../middlewares/customerAuth");
const {
  ORDER_STATUSES,
  getOrders,
  getOrderById,
  createOrder,
  updateOrderStatus,
  deleteOrder,
  claimTransfer,
} = require("../components/orders");
const {
  notifyOrderPlaced,
  notifyTransferClaimed,
  notifyStatusChanged,
} = require("../components/notifications");

const router = express.Router();

router.post(
  "/",
  optionalCustomer,
  asyncHandler(async (req, res) => {
    const { customer, items, paymentMethod } = req.body ?? {};
    if (
      !customer?.name ||
      !customer?.phone ||
      !customer?.address ||
      !Array.isArray(items) ||
      items.length === 0
    ) {
      res.status(400).json({
        error:
          "Invalid order. Send customer { name, phone, address } and a non-empty items array.",
      });
      return;
    }
    // A signed-in customer placing an order: link it to their account
    // and use their account email when the form omits one. Guests are
    // untouched — no token, no customerId, exactly as before.
    const orderCustomer = { ...customer };
    if (req.customer && !orderCustomer.email) {
      orderCustomer.email = req.customer.email;
    }
    const order = await createOrder({
      customer: orderCustomer,
      items,
      paymentMethod,
      customerId: req.customer?.id,
    });
    // Tell both sides the order exists — the admin (new order to fulfil)
    // and the buyer (order received). Except bank transfer: that order
    // is only submitted once the buyer claims the transfer, so nothing
    // is sent here — it sits in the admin list as an unpaid draft until
    // the claim, whose "transfer claimed" notification is the moment it
    // becomes a real order. Email failures never block the response;
    // notifications swallow them internally.
    if (order.paymentMethod !== "Bank transfer") {
      await notifyOrderPlaced(order);
    }
    res.status(201).json(order);
  })
);

// Bank transfer: the buyer taps "I have transferred" on the success
// screen. Records the claim on the order (when + the reference they
// typed, if any) and tells the admin to check the account. The order
// stays pending+unpaid until the admin marks it paid — this endpoint
// never marks anything paid by itself.
router.post(
  "/:id/claim-transfer",
  optionalCustomer,
  asyncHandler(async (req, res) => {
    const order = await getOrderById(req.params.id);
    if (!order) {
      res.status(404).json({ error: "Order not found." });
      return;
    }
    if (order.paymentMethod !== "Bank transfer") {
      res
        .status(400)
        .json({ error: "Only bank-transfer orders take a transfer claim." });
      return;
    }
    // A signed-in buyer may only claim their own order. Guests claim
    // the order they just placed in this session (no account to check
    // against); the order id itself is the unguessable reference.
    if (req.customer && order.customerId && order.customerId !== req.customer.id) {
      res.status(403).json({ error: "That order is not yours." });
      return;
    }
    const claimed = await claimTransfer(req.params.id, {
      reference: req.body?.reference,
    });
    if (!claimed) {
      res.status(400).json({
        error:
          "This order can no longer take a transfer claim — it may already be paid, cancelled, or claimed.",
      });
      return;
    }
    await notifyTransferClaimed(claimed);
    res.json(claimed);
  })
);

// One order by its reference — the bank-transfer page loads it so the
// buyer sees the true total and the transfer steps live there, not on
// the checkout page. Same ownership rule as the claim endpoint: a
// signed-in buyer may only fetch their own order; guests fetch by the
// order id, which is the unguessable reference. (GET /api/orders stays
// admin-only.)
router.get(
  "/:id",
  optionalCustomer,
  asyncHandler(async (req, res) => {
    const order = await getOrderById(req.params.id);
    if (!order) {
      res.status(404).json({ error: "Order not found." });
      return;
    }
    if (req.customer && order.customerId && order.customerId !== req.customer.id) {
      res.status(403).json({ error: "That order is not yours." });
      return;
    }
    res.json(order);
  })
);

// Every order — admin only. The admin dashboard is the only caller;
// a normal signed-in customer reads their own orders at
// GET /api/auth/me/orders instead.
router.get(
  "/",
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json(await getOrders());
  })
);

// Admin order status
router.put(
  "/:id",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { status } = req.body ?? {};
    if (!ORDER_STATUSES.includes(status)) {
      res
        .status(400)
        .json({ error: `status must be one of: ${ORDER_STATUSES.join(", ")}` });
      return;
    }
    const updated = await updateOrderStatus(req.params.id, status);
    if (!updated) {
      res.status(404).json({ error: "Order not found" });
      return;
    }
    // The buyer is told when their order moves — confirmed, shipped,
    // delivered (or cancelled). Skipped for the admin's own status
    // housekeeping on orders with no buyer to reach.
    const full = await getOrderById(req.params.id);
    if (full) await notifyStatusChanged(full);
    res.json(updated);
  })
);

// Delete an order outright — admin only, for test orders that never
// happened. Stock comes back and the order's notifications go with
// it. No buyer email: the order is erased, not cancelled. There is
// deliberately no button for this in the admin UI.
router.delete(
  "/:id",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const deleted = await deleteOrder(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: "Order not found." });
      return;
    }
    res.json({ deleted: deleted.id });
  })
);

module.exports = router;
