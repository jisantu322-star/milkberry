import crypto from "crypto";

const FIREBASE_DB_URL =
  process.env.FIREBASE_DATABASE_URL ||
  "https://milkberry-app-default-rtdb.asia-southeast1.firebasedatabase.app";

function parseCallbackBody(req) {
  if (typeof req.body === "string") {
    const params = new URLSearchParams(req.body);
    return Object.fromEntries(params.entries());
  }
  return req.body || {};
}

function signPPPay(params, secretKey) {
  const entries = Object.entries(params)
    .filter(
      ([k, v]) =>
        k !== "sign" && v !== undefined && v !== null && String(v) !== ""
    )
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const query = entries.map(([k, v]) => `${k}=${String(v)}`).join("&");
  const raw = secretKey ? `${query}&key=${secretKey}` : query;

  return crypto
    .createHash("md5")
    .update(Buffer.from(raw, "utf8"))
    .digest("hex")
    .toUpperCase();
}

async function fbGet(path) {
  const res = await fetch(`${FIREBASE_DB_URL}/${path}.json`);
  if (!res.ok) return null;
  return res.json();
}

async function fbPut(path, data) {
  const res = await fetch(`${FIREBASE_DB_URL}/${path}.json`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });
  return res.ok;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).send("method not allowed");
  }

  try {
    const body = parseCallbackBody(req);
    const receivedSign = String(body.sign || "").toUpperCase();
    const secretKey = process.env.PPPAY_SECRET_KEY || "";

    if (secretKey && receivedSign) {
      const computedSign = signPPPay(body, secretKey);
      if (computedSign !== receivedSign) {
        return res.status(401).send("invalid sign");
      }
    }

    const orderNo = String(body.mchOrderNo || body.orderNo || "").trim();
    const stateVal = String(body.state ?? body.status ?? "").trim();
    const isPaid = stateVal === "2" || ["SUCCESS", "PAID", "COMPLETED"].includes(stateVal.toUpperCase());

    if (!orderNo) {
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      return res.status(200).send("success");
    }

    const rawRecharges = await fbGet("recharges");
    const list = Array.isArray(rawRecharges)
      ? rawRecharges.filter(Boolean)
      : rawRecharges
        ? Object.values(rawRecharges)
        : [];

    const idx = list.findIndex((r) => String(r.orderId || "") === orderNo);
    if (idx >= 0) {
      const rec = list[idx];
      if (isPaid && !rec.processed) {
        const amt = Number(rec.amount || 0);
        rec.status = "Approved";
        rec.processed = true;
        rec.paidAt = Date.now();
        rec.payOrderId = body.payOrderId || rec.payOrderId || "";
        list[idx] = rec;
        await fbPut("recharges", list);

        const userId = String(rec.user || "").split(" ")[0];
        const rawUsers = await fbGet("users");
        const users = Array.isArray(rawUsers)
          ? rawUsers.filter(Boolean)
          : rawUsers
            ? Object.values(rawUsers)
            : [];

        const uIdx = users.findIndex((u) => String(u.id || "") === userId);
        if (uIdx >= 0 && amt > 0) {
          users[uIdx].rechargeBalance = Number(users[uIdx].rechargeBalance || 0) + amt;
          users[uIdx].totalRecharged = Number(users[uIdx].totalRecharged || 0) + amt;
          await fbPut("users", users);
        }
      }
    }

    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    return res.status(200).send("success");
  } catch (err) {
    return res.status(500).send("error");
  }
}
