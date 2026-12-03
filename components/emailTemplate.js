/**
 * Shared HTML email template — the store's quiet-showroom style.
 *
 * One place only: every email the store sends (auth codes, welcome,
 * password changes, order notifications) is wrapped here, so the
 * look stays consistent and no email is ever sent unstyled again.
 *
 * Email-client rules, all honoured here:
 * - Inline CSS only (most clients strip <style> blocks) — there is
 *   no <style> tag and no <script> anywhere in the output.
 * - Single-column layout, ~600px card, system font stack, no web
 *   fonts, no JavaScript, no background images.
 * - The store email (centurytech.it@gmail.com) is in the footer of
 *   every email, next to a line that the mail was sent by CentricLabs.
 *
 * Links: only where the app already has a real page for it. The
 * store URL comes from FRONTEND_URL; when it is unset or a local
 * address the call-to-action is simply left out rather than linked
 * somewhere broken. Verification codes are typed in, never linked.
 */
const { storeEmail } = require("./email");

const INK = "#1C2733";
const MIST = "#F6F7F9";
const COPPER = "#9c6b23";
const MUTED = "#5b6b7a";
const LINE = "#e5e7eb";
const FONT = "Arial, Helvetica, sans-serif";

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// The store's public URL, or null when there is none usable —
// FRONTEND_URL unset, or a local dev address, means no links.
function storeUrl() {
  const url = (process.env.FRONTEND_URL || "").replace(/\/+$/, "");
  if (!url || /localhost|127\.0\.0\.1/.test(url)) return null;
  return url;
}

function accountUrl() {
  const url = storeUrl();
  return url ? `${url}/account` : null;
}

function adminOrdersUrl() {
  const url = storeUrl();
  return url ? `${url}/admin/orders` : null;
}

// The page where a bank-transfer buyer completes their payment —
// account details, narration and the "I have transferred" step.
function transferUrl(orderId) {
  const url = storeUrl();
  return url ? `${url}/checkout/bank-transfer?order=${orderId}` : null;
}

function para(text) {
  return (
    `<p style="margin:0 0 12px 0;font-family:${FONT};` +
    `font-size:15px;line-height:1.6;color:${INK};">${escapeHtml(text)}</p>`
  );
}

// The 6-digit code, big and easy to copy.
function codeBlock(code) {
  return (
    `<p style="text-align:center;margin:24px 0;">` +
    `<span style="display:inline-block;background-color:${MIST};` +
    `border:1px solid ${LINE};border-radius:8px;padding:16px 24px;` +
    `font-family:${FONT};font-size:32px;font-weight:bold;` +
    `letter-spacing:6px;color:${INK};">${escapeHtml(code)}</span></p>`
  );
}

// Label/value rows (order number, total, payment method...).
function detailsTable(rows) {
  const inner = rows
    .map(
      ([label, value]) =>
        `<tr>` +
        `<td style="padding:8px 0;font-family:${FONT};font-size:14px;color:${MUTED};">${escapeHtml(label)}</td>` +
        `<td align="right" style="padding:8px 0;font-family:${FONT};font-size:14px;font-weight:bold;color:${INK};">${escapeHtml(value)}</td>` +
        `</tr>`
    )
    .join("");
  return (
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" ` +
    `style="margin:16px 0;border-top:1px solid ${LINE};">${inner}</table>`
  );
}

// A single copper call-to-action button. Returns "" when there is no
// usable URL, so callers never have to check.
function actionButton(label, url) {
  if (!url) return "";
  return (
    `<p style="margin:24px 0 4px 0;text-align:center;">` +
    `<a href="${escapeHtml(url)}" style="display:inline-block;` +
    `background-color:${COPPER};color:#ffffff;font-family:${FONT};` +
    `font-size:15px;font-weight:bold;text-decoration:none;` +
    `padding:12px 28px;border-radius:999px;">${escapeHtml(label)}</a></p>`
  );
}

// Wrap a body into the full email: { html, text }. bodyText is the
// existing plain-text wording, kept exactly as it was — only the
// footer lines are added. bodyHtml is the same content, styled.
function wrapEmail({ heading, bodyHtml, bodyText }) {
  const text =
    `${bodyText}\n\n—\n` +
    `Sent by CentricLabs · Questions? Email ${storeEmail()}`;
  const html =
    `<!DOCTYPE html>\n` +
    `<html lang="en">\n` +
    `<head>\n` +
    `<meta charset="utf-8">\n` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
    `<title>${escapeHtml(heading)}</title>\n` +
    `</head>\n` +
    `<body style="margin:0;padding:0;background-color:${MIST};">\n` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:${MIST};">\n` +
    `<tr><td align="center" style="padding:24px 12px;">\n` +
    `<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;">\n` +
    `<tr><td style="padding:8px 8px 16px 8px;">\n` +
    `<span style="font-family:${FONT};font-size:22px;font-weight:bold;color:${INK};">CentricLabs</span>\n` +
    `<div style="width:48px;height:3px;background-color:${COPPER};margin-top:8px;"></div>\n` +
    `</td></tr>\n` +
    `<tr><td style="background-color:#ffffff;border-radius:8px;padding:32px 28px;">\n` +
    `<h1 style="margin:0 0 16px 0;font-family:${FONT};font-size:22px;line-height:1.3;color:${INK};">${escapeHtml(heading)}</h1>\n` +
    bodyHtml +
    `\n</td></tr>\n` +
    `<tr><td style="padding:20px 8px 8px 8px;font-family:${FONT};font-size:12px;line-height:1.6;color:${MUTED};text-align:center;">\n` +
    `Sent by CentricLabs · Questions? Email ` +
    `<a href="mailto:${escapeHtml(storeEmail())}" style="color:${COPPER};">${escapeHtml(storeEmail())}</a>\n` +
    `</td></tr>\n` +
    `</table>\n` +
    `</td></tr>\n` +
    `</table>\n` +
    `</body>\n` +
    `</html>`;
  return { html, text };
}

module.exports = {
  escapeHtml,
  storeUrl,
  accountUrl,
  adminOrdersUrl,
  transferUrl,
  para,
  codeBlock,
  detailsTable,
  actionButton,
  wrapEmail,
};
