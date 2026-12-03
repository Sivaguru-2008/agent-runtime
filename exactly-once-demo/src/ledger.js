// A fake "outside world" that stands in for Stripe + an email provider.
// It does no real I/O — it just COUNTS side effects so we can prove how many
// times each one actually fired. Every push here is a real-money / real-email
// event in production.

export function makeLedger() {
  const charges = [];
  const receipts = [];
  let chargeSeq = 0;
  let emailSeq = 0;

  return {
    charges,
    receipts,

    // chargeCard -> Stripe. Each call is a distinct capture of real money.
    chargeCard({ amount }) {
      const chargeId = "ch_" + String(++chargeSeq).padStart(4, "0");
      charges.push({ chargeId, amount });
      return { chargeId, amount, status: "captured" };
    },

    // sendReceipt -> email provider. Each call sends a real email.
    sendReceipt({ to }) {
      const messageId = "rcpt_" + ++emailSeq;
      receipts.push({ messageId, to });
      return { messageId, to, status: "sent" };
    },

    totalCharged() {
      return charges.reduce((sum, c) => sum + c.amount, 0);
    },
  };
}

// Route a tool call to the fake ledger. This is the "agent's tool dispatcher".
export function realTool(ledger, tool, input) {
  if (tool === "chargeCard") return ledger.chargeCard(input);
  if (tool === "sendReceipt") return ledger.sendReceipt(input);
  throw new Error("unknown tool: " + tool);
}
