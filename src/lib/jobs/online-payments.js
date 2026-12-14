const { checkOnlinePayments } = require("../parentPayments");

// Parent payments the Stripe webhook may have missed: bank payments clearing
// or failing, checkouts abandoned, refunds and bank returns.
async function runOnlinePaymentCheck() {
  return checkOnlinePayments();
}

module.exports = { runOnlinePaymentCheck };
