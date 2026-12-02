const express = require("express");
const { asyncHandler } = require("../middlewares/errorHandler");
const { requireCustomer } = require("../middlewares/customerAuth");
const {
  isJwtConfigured,
  registerCustomer,
  loginCustomer,
  getCustomerById,
} = require("../components/customers");
const { getOrders } = require("../components/orders");

// Without JWT_SECRET there is no safe way to sign tokens — refuse with a
// clear 503 naming the missing var instead of signing with a fallback.
function jwtGuard(req, res, next) {
  if (!isJwtConfigured()) {
    res.status(503).json({
      error:
        "Customer sign-in is not configured on this server — add JWT_SECRET to the backend .env file.",
    });
    return;
  }
  next();
}

const router = express.Router();

router.post(
  "/register",
  jwtGuard,
  asyncHandler(async (req, res) => {
    const { name, email, phone, password } = req.body ?? {};
    const result = await registerCustomer({ name, email, phone, password });
    res.status(201).json(result);
  })
);

router.post(
  "/login",
  jwtGuard,
  asyncHandler(async (req, res) => {
    const { email, password } = req.body ?? {};
    const result = await loginCustomer({ email, password });
    res.json(result);
  })
);

router.get(
  "/me",
  jwtGuard,
  requireCustomer,
  asyncHandler(async (req, res) => {
    res.json(req.customer);
  })
);

// A customer's own orders only — never anyone else's. Newest first.
router.get(
  "/me/orders",
  jwtGuard,
  requireCustomer,
  asyncHandler(async (req, res) => {
    const all = await getOrders();
    const mine = all
      .filter((o) => o.customerId === req.customer.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    res.json(mine);
  })
);

module.exports = router;
