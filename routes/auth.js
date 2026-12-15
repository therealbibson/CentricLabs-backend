const express = require("express");
const { asyncHandler } = require("../middlewares/errorHandler");
const { requireCustomer } = require("../middlewares/customerAuth");
const { rateLimit } = require("../middlewares/rateLimit");
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, message: "Too many sign-in attempts — wait a few minutes and try again." });
const {
  isJwtConfigured,
  registerCustomer,
  loginCustomer,
  verifyEmail,
  resendCode,
  forgotPassword,
  resetPassword,
  getCustomerById,
  updateMyProfile,
  changeMyPassword,
  getMyAddresses,
  addMyAddress,
  updateMyAddress,
  deleteMyAddress,
  setDefaultMyAddress,
  deleteMyAccount,
} = require("../components/customers");
const { isEmailConfigured } = require("../components/notifications");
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

// Register / forgot-password / resend-code all promise a code by
// email. Without Brevo there is no way to deliver it — refuse with a
// clear 503 naming the missing var instead of creating an account
// that can never receive its code.
function emailGuard(req, res, next) {
  if (!isEmailConfigured()) {
    res.status(503).json({
      error:
        "Email is not connected on this server — add BREVO_API_KEY to the backend .env file.",
    });
    return;
  }
  next();
}

const router = express.Router();

router.post(
  "/register",
  authLimiter,
  jwtGuard,
  emailGuard,
  asyncHandler(async (req, res) => {
    const { name, email, phone, password } = req.body ?? {};
    const result = await registerCustomer({ name, email, phone, password });
    // No token here: the account is UNVERIFIED until the code is
    // entered (verifyEmail). Registration alone never verifies.
    res.status(201).json(result);
  })
);

// The ONLY step that verifies an account: a correct, unexpired,
// unused code. Returns a JWT in the same step, so verification signs
// the user in — and the welcome email goes out from verifyEmail.
router.post(
  "/verify-email",
  authLimiter,
  jwtGuard,
  asyncHandler(async (req, res) => {
    const { email, code } = req.body ?? {};
    const result = await verifyEmail({ email, code });
    res.json(result);
  })
);

router.post(
  "/resend-code",
  authLimiter,
  jwtGuard,
  emailGuard,
  asyncHandler(async (req, res) => {
    const { email, purpose } = req.body ?? {};
    const result = await resendCode({ email, purpose });
    res.json(result);
  })
);

router.post(
  "/login",
  authLimiter,
  jwtGuard,
  asyncHandler(async (req, res) => {
    const { email, password } = req.body ?? {};
    const result = await loginCustomer({ email, password });
    res.json(result);
  })
);

// Always answers success — never reveal whether the email has an
// account. Only an existing account gets a code.
router.post(
  "/forgot-password",
  authLimiter,
  jwtGuard,
  emailGuard,
  asyncHandler(async (req, res) => {
    const { email } = req.body ?? {};
    const result = await forgotPassword({ email });
    res.json(result);
  })
);

router.post(
  "/reset-password",
  authLimiter,
  jwtGuard,
  asyncHandler(async (req, res) => {
    const { email, code, newPassword } = req.body ?? {};
    const result = await resetPassword({ email, code, newPassword });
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

// ---- Settings: your own profile, password, addresses, account ----

// Name and phone only — email and role are never taken from the client.
router.put(
  "/me",
  jwtGuard,
  requireCustomer,
  asyncHandler(async (req, res) => {
    const { name, phone } = req.body ?? {};
    res.json(await updateMyProfile(req.customer.id, { name, phone }));
  })
);

// A fresh token comes back (other sessions are signed out) — the
// frontend stores it so this session keeps working.
router.post(
  "/me/change-password",
  jwtGuard,
  requireCustomer,
  asyncHandler(async (req, res) => {
    const { currentPassword, newPassword } = req.body ?? {};
    res.json(
      await changeMyPassword(req.customer.id, {
        currentPassword,
        newPassword,
      })
    );
  })
);

router.get(
  "/me/addresses",
  jwtGuard,
  requireCustomer,
  asyncHandler(async (req, res) => {
    res.json(await getMyAddresses(req.customer.id));
  })
);

router.post(
  "/me/addresses",
  jwtGuard,
  requireCustomer,
  asyncHandler(async (req, res) => {
    const list = await addMyAddress(req.customer.id, req.body ?? {});
    res.status(201).json(list);
  })
);

router.put(
  "/me/addresses/:addressId",
  jwtGuard,
  requireCustomer,
  asyncHandler(async (req, res) => {
    res.json(
      await updateMyAddress(
        req.customer.id,
        req.params.addressId,
        req.body ?? {}
      )
    );
  })
);

router.delete(
  "/me/addresses/:addressId",
  jwtGuard,
  requireCustomer,
  asyncHandler(async (req, res) => {
    res.json(await deleteMyAddress(req.customer.id, req.params.addressId));
  })
);

router.post(
  "/me/addresses/:addressId/default",
  jwtGuard,
  requireCustomer,
  asyncHandler(async (req, res) => {
    res.json(
      await setDefaultMyAddress(req.customer.id, req.params.addressId)
    );
  })
);

// Close your own account. The password in the body confirms it is
// really you; the last super admin is refused.
router.delete(
  "/me",
  jwtGuard,
  requireCustomer,
  asyncHandler(async (req, res) => {
    const { password } = req.body ?? {};
    res.json(await deleteMyAccount(req.customer.id, { password }));
  })
);

module.exports = router;
