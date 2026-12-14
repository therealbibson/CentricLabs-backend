const express = require("express");
const { isPaystackConfigured, isFlutterwaveConfigured } = require("../components/payments");
const { isEmailConfigured } = require("../components/notifications");
const { getContactSettings } = require("../components/siteSettings");
const { asyncHandler } = require("../middlewares/errorHandler");

const router = express.Router();

// Public store configuration the checkout needs: the bank account a
// transfer goes to, and which online providers are connected. Only
// values that are meant to be shown to customers — no secrets here.
// Bank details come from BANK_NAME / BANK_ACCOUNT_NUMBER /
// BANK_ACCOUNT_NAME in the backend .env; when any is missing the
// checkout says so plainly instead of showing a blank box.
router.get("/", asyncHandler(async (req, res) => {
  const bankName = process.env.BANK_NAME || "";
  const bankAccountNumber = process.env.BANK_ACCOUNT_NUMBER || "";
  const bankAccountName = process.env.BANK_ACCOUNT_NAME || "";
  res.json({
    bank: {
      name: bankName,
      accountNumber: bankAccountNumber,
      accountName: bankAccountName,
      configured: Boolean(bankName && bankAccountNumber && bankAccountName),
    },
    payments: {
      paystack: isPaystackConfigured(),
      flutterwave: isFlutterwaveConfigured(),
    },
    notifications: {
      email: isEmailConfigured(),
    },
    contact: await getContactSettings(),
  });
}));

module.exports = router;
