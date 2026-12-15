const mongoose = require("mongoose");

const OrderSchema = new mongoose.Schema(
  {
    orderId: { type: String, required: true, unique: true },
    customer: {
      name: { type: String, required: true },
      phone: { type: String, required: true },
      email: { type: String },
      address: { type: String, required: true },
    },
    items: [
      {
        id: { type: String, required: true },
        name: { type: String, required: true },
        price: { type: Number, required: true, min: 0 },
        qty: { type: Number, required: true, default: 1, min: 1 },
      },
    ],
    total: { type: Number, required: true, min: 0 },
    paymentMethod: { type: String, required: true, default: "Pay on delivery" },
    // "unpaid" until a provider confirms the money (or the admin records
    // it); "paid" only ever set after a successful provider verification.
    paymentStatus: {
      type: String,
      required: true,
      enum: ["unpaid", "paid"],
      default: "unpaid",
    },
    // Paystack reference / Flutterwave tx_ref for online payments.
    paymentReference: { type: String },
    // Bank transfer: the buyer taps "I have transferred" on the
    // success screen. The order stays pending/unpaid until the admin
    // marks it paid — this is only the buyer's claim, with the
    // reference they typed in (if any).
    transferClaimedAt: { type: Date },
    transferReference: { type: String },
    // Registered customer who placed the order (customer accounts).
    // Guest orders have no customerId.
    customerId: { type: String },
    // SHA-256 hash of the one-time order access token returned only to
    // the buyer at creation. Lets a guest reopen/claim their bank
    // transfer without making the order id alone a key to their PII.
    accessTokenHash: { type: String },
    status: {
      type: String,
      required: true,
      enum: ["pending", "confirmed", "shipped", "delivered", "cancelled"],
      default: "pending",
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model("Order", OrderSchema);
