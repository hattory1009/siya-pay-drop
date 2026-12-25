import { createRemoteJWKSet, jwtVerify } from "jose";
import { getSql } from "@/lib/db";
import { nid } from "@/lib/siya/format";

const liveJwks = createRemoteJWKSet(new URL("https://pay.yandex.ru/api/jwks"));
const testJwks = createRemoteJWKSet(new URL("https://sandbox.pay.yandex.ru/api/jwks"));

let payReady: Promise<void> | null = null;

export function ensurePayColumns() {
  payReady ??= (async () => {
    const sql = await getSql();
    await sql`alter table shop_settings add column if not exists yandex_pay_key text not null default ''`;
    await sql`alter table shop_settings add column if not exists yandex_pay_sandbox boolean not null default true`;
  })().catch((error) => {
    payReady = null;
    throw error;
  });
  return payReady;
}

type PayKeys = {
  yookassa_shop_id: string;
  yookassa_secret: string;
  yandex_pay_key: string;
  yandex_pay_sandbox: boolean;
};

export async function payKeys() {
  await ensurePayColumns();
  const sql = await getSql();
  const rows = await sql<PayKeys>`
    select yookassa_shop_id, yookassa_secret, yandex_pay_key, yandex_pay_sandbox
    from shop_settings where id = 1
  `;
  const row = rows[0];
  return {
    yookassa: Boolean(row?.yookassa_shop_id && row?.yookassa_secret),
    yandex: Boolean(row?.yandex_pay_key),
    shopId: row?.yookassa_shop_id ?? "",
    secret: row?.yookassa_secret ?? "",
    yandexKey: row?.yandex_pay_key ?? "",
    sandbox: row?.yandex_pay_sandbox !== false,
  };
}

function rub(kopecks: number) {
  return (kopecks / 100).toFixed(2);
}

function yandexBase(sandbox: boolean) {
  return sandbox ? "https://sandbox.pay.yandex.ru" : "https://pay.yandex.ru";
}

export async function markOrderPaid(orderId: string, provider: string) {
  const sql = await getSql();
  const orders = await sql<{ status: string }>`select status from orders where id = ${orderId}`;
  const order = orders[0];
  if (!order) return;
  await sql`
    update payments set status = 'succeeded'
    where order_id = ${orderId} and provider = ${provider} and status <> 'succeeded'
  `;
  if (order.status !== "new") return;
  await sql`update orders set status = 'paid' where id = ${orderId} and status = 'new'`;
  await sql`
    insert into order_status_events (id, order_id, from_status, to_status, actor_id)
    values (${nid("ev")}, ${orderId}, 'new', 'paid', 'payment')
  `;
}

async function markPayment(orderId: string, provider: string, status: string) {
  const sql = await getSql();
  await sql`
    update payments set status = ${status}
    where order_id = ${orderId} and provider = ${provider}
  `;
}

function readPaymentStatus(payload: unknown): string {
  const root = payload as { data?: Record<string, unknown>; paymentStatus?: string; order?: { paymentStatus?: string } };
  const data = (root?.data ?? root) as {
    paymentStatus?: string;
    order?: { paymentStatus?: string };
    payment?: { paymentStatus?: string };
  };
  return data?.order?.paymentStatus || data?.paymentStatus || data?.payment?.paymentStatus || "";
}

export async function syncOrderPayments(orderId: string) {
  const keys = await payKeys();
  const sql = await getSql();
  const orders = await sql<{ status: string }>`select status from orders where id = ${orderId}`;
  if (orders[0]?.status !== "new") return;
  const payments = await sql<{ provider: string; external_id: string; status: string }>`
    select provider, external_id, status from payments
    where order_id = ${orderId} and status = 'pending'
  `;
  for (const payment of payments) {
    if (payment.provider === "yookassa" && keys.yookassa && !payment.external_id.startsWith("local-")) {
      const response = await fetch(`https://api.yookassa.ru/v3/payments/${encodeURIComponent(payment.external_id)}`, {
        headers: { Authorization: `Basic ${btoa(`${keys.shopId}:${keys.secret}`)}` },
        signal: AbortSignal.timeout(8000),
      }).catch(() => null);
      if (!response?.ok) continue;
      const body = (await response.json()) as { status?: string };
      if (body.status === "succeeded" || body.status === "waiting_for_capture") await markOrderPaid(orderId, "yookassa");
      if (body.status === "canceled") await markPayment(orderId, "yookassa", "canceled");
    }
    if (payment.provider === "yandex-pay" && keys.yandex) {
      const response = await fetch(
        `${yandexBase(keys.sandbox)}/api/merchant/v1/orders/${encodeURIComponent(payment.external_id)}`,
        {
          headers: { Authorization: `Api-Key ${keys.yandexKey}` },
          signal: AbortSignal.timeout(8000),
        },
      ).catch(() => null);
      if (!response?.ok) continue;
      const status = readPaymentStatus(await response.json());
      if (status === "CAPTURED") await markOrderPaid(orderId, "yandex-pay");
      if (status === "FAILED") await markPayment(orderId, "yandex-pay", "failed");
      if (status === "REFUNDED") await markPayment(orderId, "yandex-pay", "refunded");
    }
  }
}

export async function otherPaymentStarted(orderId: string, provider: string) {
  const sql = await getSql();
  const rows = await sql<{ provider: string }>`
    select provider from payments
    where order_id = ${orderId}
      and status = 'pending'
      and provider <> ${provider}
      and external_id not like 'local-%'
      and created_at > now() - interval '15 minutes'
  `;
  return rows.length > 0;
}

export async function createYandexPayment(input: {
  orderId: string;
  number: string;
  total: number;
  phone: string;
  email: string;
  origin: string;
  lines: { product_id: string | null; name: string; qty: number; line_total: number }[];
  deliveryName: string;
  deliveryPrice: number;
}) {
  const keys = await payKeys();
  if (!keys.yandexKey) throw new Error("Ключ Яндекс Пэй не сохранён");
  const sql = await getSql();
  const previous = await sql<{ external_id: string; status: string }>`
    select external_id, status from payments
    where order_id = ${input.orderId} and provider = 'yandex-pay'
    order by created_at desc
  `;
  const open = previous.find((row) => row.status === "pending");
  const failed = previous.filter((row) => row.status === "failed").length;
  const yandexOrderId = open?.external_id || (failed ? `${input.orderId}-${failed + 1}` : input.orderId);
  const items = input.lines.map((line) => ({
    productId: (line.product_id || "item").slice(0, 2048),
    title: (line.name || "Товар").slice(0, 2048),
    quantity: { count: String(line.qty || 1) },
    total: rub(line.line_total),
    receipt: { tax: 1 },
  }));
  if (input.deliveryPrice > 0) {
    items.push({
      productId: "delivery",
      title: (input.deliveryName || "Способ получения").slice(0, 2048),
      quantity: { count: "1" },
      total: rub(input.deliveryPrice),
      receipt: { tax: 1 },
    });
  }
  if (!items.length) {
    items.push({
      productId: input.orderId,
      title: input.number,
      quantity: { count: "1" },
      total: rub(input.total),
      receipt: { tax: 1 },
    });
  }
  const contact = input.email.includes("@") && !input.email.endsWith("@phone.siya.shop") ? input.email : input.phone;
  const response = await fetch(`${yandexBase(keys.sandbox)}/api/merchant/v1/orders`, {
    method: "POST",
    headers: {
      Authorization: `Api-Key ${keys.yandexKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      orderId: yandexOrderId,
      currencyCode: "RUB",
      availablePaymentMethods: ["CARD", "SPLIT"],
      purpose: input.number,
      fiscalContact: contact || undefined,
      redirectUrls: {
        onSuccess: `${input.origin}/account/orders/${input.orderId}`,
        onError: `${input.origin}/account/orders/${input.orderId}`,
        onAbort: `${input.origin}/account/orders/${input.orderId}`,
      },
      cart: {
        items,
        total: { amount: rub(input.total) },
      },
    }),
  });
  const payload = (await response.json().catch(() => ({}))) as {
    data?: { paymentUrl?: string };
    reason?: string;
    status?: string;
  };
  const url = payload.data?.paymentUrl;
  if (!response.ok || !url) throw new Error("Яндекс Пэй не принял заказ. Проверьте ключ и тестовую среду.");
  if (!open) {
    await sql`
      insert into payments (id, order_id, provider, external_id, status, amount, idempotence_key)
      values (${nid("pay")}, ${input.orderId}, 'yandex-pay', ${yandexOrderId}, 'pending', ${input.total}, ${nid("yp")})
    `;
  }
  return url;
}

async function verifyYandexJwt(token: string, sandbox: boolean) {
  const first = sandbox ? testJwks : liveJwks;
  const second = sandbox ? liveJwks : testJwks;
  try {
    return await jwtVerify(token, first, { algorithms: ["ES256"] });
  } catch {
    return jwtVerify(token, second, { algorithms: ["ES256"] });
  }
}

export async function handleYandexWebhook(request: Request) {
  const keys = await payKeys();
  const raw = (await request.text()).trim();
  if (!raw || !keys.yandexKey) return Response.json({ status: "fail" }, { status: 400 });
  let verified;
  try {
    verified = await verifyYandexJwt(raw, keys.sandbox);
  } catch {
    return Response.json({ status: "fail", reasonCode: "UNAUTHORIZED" }, { status: 401 });
  }
  const event = verified.payload as {
    event?: string;
    order?: { orderId?: string; paymentStatus?: string };
    operation?: { orderId?: string; status?: string; operationType?: string };
  };
  const yandexOrderId = event.order?.orderId || event.operation?.orderId || "";
  if (!yandexOrderId) return Response.json({ status: "success" });
  const sql = await getSql();
  const rows = await sql<{ order_id: string }>`
    select order_id from payments where provider = 'yandex-pay' and external_id = ${yandexOrderId}
  `;
  const orderId = rows[0]?.order_id;
  if (!orderId) return Response.json({ status: "success" });
  const paymentStatus = event.order?.paymentStatus || "";
  const operation = event.operation;
  if (paymentStatus === "CAPTURED" || (operation?.operationType === "CAPTURE" && operation.status === "SUCCESS")) {
    await markOrderPaid(orderId, "yandex-pay");
  } else if (paymentStatus === "FAILED" || operation?.status === "FAIL") {
    await markPayment(orderId, "yandex-pay", "failed");
  } else if (paymentStatus === "REFUNDED" || (operation?.operationType === "REFUND" && operation.status === "SUCCESS")) {
    await markPayment(orderId, "yandex-pay", "refunded");
  }
  return Response.json({ status: "success" });
}
