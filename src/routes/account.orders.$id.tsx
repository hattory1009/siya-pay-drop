import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { RedirectToSignIn, SignInGate } from "@/lib/auth/gates";
import { OrderChat } from "@/components/siya/chat";
import { Frame } from "@/components/siya/shell";
import { confirmTestPayment, getOrder, getStorefront, startPayment, startYandexPayment } from "@/lib/siya/api";
import { money, statusLabel } from "@/lib/siya/format";

export const Route = createFileRoute("/account/orders/$id")({
  loader: () => getStorefront(),
  component: OrderPage,
});

function OrderPage() {
  const data = Route.useLoaderData();
  return (
    <Frame data={data}>
      <SignInGate fallback={<RedirectToSignIn />}>
        <OrderBody />
      </SignInGate>
    </Frame>
  );
}

function OrderBody() {
  const { id } = Route.useParams();
  const [payload, setPayload] = useState<Awaited<ReturnType<typeof getOrder>> | null>(null);
  const [error, setError] = useState("");

  function reload() {
    getOrder({ data: id })
      .then(setPayload)
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Заказ не открылся"));
  }

  useEffect(() => {
    reload();
  }, [id]);

  if (!payload?.order) {
    return <p className="mx-auto max-w-3xl px-4 py-10 text-muted">{error || "Открываем заказ…"}</p>;
  }
  const { order, items, events, livePayments, yandexPay } = payload;
  function pay(kind: "yoo" | "yandex" | "test") {
    setError("");
    const run =
      kind === "yandex" ? startYandexPayment({ data: order.id }) : kind === "yoo" ? startPayment({ data: order.id }) : null;
    if (!run) {
      confirmTestPayment({ data: order.id })
        .then(reload)
        .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Оплата не прошла"));
      return;
    }
    run
      .then((result) => {
        if (result.mode === "redirect" && result.url) {
          window.location.href = result.url;
          return;
        }
        if (result.mode === "test") return confirmTestPayment({ data: order.id }).then(reload);
        reload();
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Оплата не прошла"));
  }
  return (
    <div className="mx-auto max-w-5xl px-4 py-10">
      <Link to="/account" className="text-sm text-muted">
        Кабинет
      </Link>
      <div className="mt-4 grid gap-8 md:grid-cols-[1fr_1fr]">
      <div>
        <p className="text-sm text-muted">{statusLabel(order.status)}</p>
        <h1 className="font-display text-5xl">{order.number}</h1>
        <p className="mt-2 text-sm text-muted">Чат рядом — только про товары этого заказа.</p>
        <p className="mt-2 text-sm text-muted">
          {order.customer_name} · {order.customer_phone}
        </p>
        <p className="mt-4 text-sm">
          {order.delivery_name}, {money(order.delivery_price)}
        </p>
        <p className="text-sm text-muted">{order.address}</p>
        <ul className="mt-6 divide-y divide-ink/10 border-y border-ink/10">
          {items.map((item) => (
            <li key={item.id} className="flex justify-between py-3 text-sm">
              <span>
                {item.name} × {item.qty}
              </span>
              <span className="tabular-nums">{money(item.line_total)}</span>
            </li>
          ))}
        </ul>
        <p className="mt-4 font-display text-3xl tabular-nums">{money(order.total)}</p>
        {order.status === "new" && livePayments ? (
          <button type="button" className="mt-4 h-12 rounded-full bg-primary px-6 text-sm text-on-primary" onClick={() => pay("yoo")}>
            Оплатить через ЮKassa
          </button>
        ) : null}
        {order.status === "new" && yandexPay ? (
          <button type="button" className="mt-4 ml-2 h-12 rounded-full bg-primary px-6 text-sm text-on-primary" onClick={() => pay("yandex")}>
            Оплатить через Яндекс Пэй
          </button>
        ) : null}
        {order.status === "new" && !livePayments && !yandexPay ? (
          <button type="button" className="mt-4 h-12 rounded-full bg-primary px-6 text-sm text-on-primary" onClick={() => pay("test")}>
            Тестовая оплата
          </button>
        ) : null}
        {!livePayments && !yandexPay && order.status === "new" ? (
          <p className="mt-2 text-sm text-muted">Ключи ещё не сохранены. Кнопка отмечает заказ оплаченным и ничего не списывает.</p>
        ) : null}
        {livePayments && yandexPay && order.status === "new" ? (
          <p className="mt-2 text-sm text-muted">Можно выбрать любой способ. После оплаты вторая кнопка исчезнет.</p>
        ) : null}
        {error ? <p className="mt-3 text-sm text-primary">{error}</p> : null}
        <ol className="mt-6 space-y-1 text-sm text-muted">
          {events.map((event) => (
            <li key={event.id}>
              {statusLabel(event.to_status)}
            </li>
          ))}
        </ol>
      </div>
      <Link to="/account/chat" search={{ about: "", order: order.id }} className="mt-8 inline-flex text-sm text-muted">
        Этот же чат в общем списке
      </Link>
      <OrderChat orderId={order.id} about={items.map((item) => item.name).join(", ")} />
      </div>
    </div>
  );
}
