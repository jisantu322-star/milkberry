import crypto from "crypto";

function md5Upper(str) {
  return crypto.createHash("md5").update(str).digest("hex").toUpperCase();
}

function buildSign(params, secretKey) {
  const keys = Object.keys(params)
    .filter(
      (k) =>
        k !== "sign" &&
        params[k] !== undefined &&
        params[k] !== null &&
        String(params[k]) !== ""
    )
    .sort();

  const base = keys.map((k) => `${k}=${params[k]}`).join("&");
  return md5Upper(`${base}&key=${secretKey}`);
}

function normalizeIndiaPhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === 10) return digits;
  return digits || "9876543210";
}

function extractPayUrl(data) {
  if (!data || typeof data !== "object") return "";
  return (
    data.payUrl ||
    data.pay_url ||
    data.checkoutUrl ||
    data.paymentUrl ||
    data?.data?.payUrl ||
    data?.data?.pay_url ||
    data?.data?.checkoutUrl ||
    data?.data?.paymentUrl ||
    ""
  );
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  try {
    const mchNo = (process.env.PPPAY_MCH_NO || "").trim();
    const appId = (process.env.PPPAY_APP_ID || "").trim();
    const secretKey = (process.env.PPPAY_SECRET_KEY || "").trim();
    const envWayCode = (process.env.PPPAY_INDIA_WAY_CODE || "").trim();
    const gatewayUrl = (
      process.env.PPPAY_API_URL || "https://pay.pppaypros.com/api/pay/pay"
    ).trim();

    if (!mchNo || !appId || !secretKey) {
      return res.status(500).json({
        ok: false,
        error: "Missing PPPAY_MCH_NO, PPPAY_APP_ID, or PPPAY_SECRET_KEY"
      });
    }

    const body =
      typeof req.body === "string"
        ? JSON.parse(req.body || "{}")
        : req.body || {};

    const amountRupees = Number(body.amount || 0);
    if (!Number.isFinite(amountRupees) || amountRupees <= 0) {
      return res.status(400).json({ ok: false, error: "Invalid amount" });
    }

    const multiplier = Number(body.multiplier || 100);
    const mchOrderNo = String(body.mchOrderNo || `ORD_${Date.now()}`);
    const customerName = String(body.customerName || "Customer").slice(0, 64);
    const customerEmail = String(
      body.customerEmail || "customer@example.com"
    ).slice(0, 64);
    const customerPhone = normalizeIndiaPhone(body.customerPhone).slice(0, 64);
    const wayCode = String(body.wayCode || envWayCode || "").trim();

    const payload = {
      mchNo,
      appId,
      mchOrderNo,
      amount: Math.round(amountRupees * multiplier),
      customerName,
      customerEmail,
      customerPhone
    };

    if (wayCode) {
      payload.wayCode = wayCode;
    }

    payload.sign = buildSign(payload, secretKey);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);

    let gatewayRes;
    try {
      gatewayRes = await fetch(gatewayUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
    } catch (fetchErr) {
      clearTimeout(timer);
      return res.status(502).json({
        ok: false,
        error: "Gateway fetch failed",
        code: fetchErr?.cause?.code || fetchErr?.name || "FETCH_FAILED",
        msg: fetchErr?.cause?.message || fetchErr?.message || String(fetchErr),
        gatewayUrl
      });
    } finally {
      clearTimeout(timer);
    }

    const rawText = await gatewayRes.text();
    let parsed = null;
    try {
      parsed = JSON.parse(rawText);
    } catch (_) {
      parsed = { rawText };
    }

    const payUrl = extractPayUrl(parsed);
    const gatewayCode = parsed?.code ?? parsed?.data?.code;
    const gatewayMsg =
      parsed?.msg || parsed?.message || parsed?.data?.msg || "";

    const ok =
      gatewayRes.ok &&
      Boolean(payUrl) &&
      (gatewayCode === undefined ||
        gatewayCode === 0 ||
        String(gatewayCode) === "0" ||
        String(gatewayCode) === "200");

    return res.status(200).json({
      ok,
      payUrl: payUrl || null,
      mchOrderNo,
      code: gatewayCode ?? null,
      msg:
        gatewayMsg ||
        (ok ? "Order created" : "PP Pay did not return payUrl"),
      raw: parsed
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err?.message || "Server error",
      code: err?.cause?.code || err?.name || "SERVER_ERROR"
    });
  }
}
