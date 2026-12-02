const mongoose = require("mongoose");

// In-app notification, delivered to the admin dashboard bell or to a
// customer's My Account page. Email (Brevo) is sent alongside for the
// same events, but the record here is what "keep track" means inside
// the store — it survives even when no email address is on file.
//
// audience: "admin" for the store owner, or a registered customer's id.
// type: what happened, so the UI can group or icon it later.
// read: false until the recipient opens / taps it.
const NotificationSchema = new mongoose.Schema(
  {
    notificationId: { type: String, required: true, unique: true },
    audience: { type: String, required: true },
    type: { type: String, required: true },
    title: { type: String, required: true },
    message: { type: String, required: true },
    orderId: { type: String },
    read: { type: Boolean, default: false },
  },
  { timestamps: true }
);

module.exports = mongoose.model("Notification", NotificationSchema);
