const express = require("express");
const { asyncHandler } = require("../middlewares/errorHandler");
const { optionalCustomer } = require("../middlewares/customerAuth");
const {
  getNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  unreadCount,
} = require("../components/notifications");

const router = express.Router();

// One audience per caller: an admin or super admin customer's JWT
// reads the admin feed (new orders, payments, transfer claims); any
// other customer JWT reads that customer's own feed. A request with
// no valid token gets 401 — notifications are never shared across
// accounts.
function resolveAudience(req, res, next) {
  optionalCustomer(req, res, () => {
    if (!req.customer) {
      res.status(401).json({ error: "Sign in to continue." });
      return;
    }
    req.audience =
      req.customer.role === "admin" || req.customer.role === "super_admin"
        ? "admin"
        : req.customer.id;
    next();
  });
}

router.get(
  "/",
  resolveAudience,
  asyncHandler(async (req, res) => {
    res.json(await getNotifications(req.audience));
  })
);

router.get(
  "/unread-count",
  resolveAudience,
  asyncHandler(async (req, res) => {
    res.json({ unread: await unreadCount(req.audience) });
  })
);

router.post(
  "/read-all",
  resolveAudience,
  asyncHandler(async (req, res) => {
    res.json(await markAllNotificationsRead(req.audience));
  })
);

router.post(
  "/:id/read",
  resolveAudience,
  asyncHandler(async (req, res) => {
    const updated = await markNotificationRead(req.params.id, req.audience);
    if (!updated) {
      res.status(404).json({ error: "Notification not found." });
      return;
    }
    res.json(updated);
  })
);

module.exports = router;
