import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { OrderChat, ShopChat } from "@/components/siya/chat";
import {
  adminChats,
  adminOrders,
  adminOverview,
  adminPages,
  adminProducts,
  adminSettings,
  adminUsers,
  deleteAccount,
  deleteBlock,
  deleteDelivery,
  deleteMenuItem,
  moveMenuItem,
  deletePage,
  deleteProduct,
  getMe,
  getOrder,
  mailAlerts,
  mailLogs,
  getStorefront,
  inviteManager,
  moveBlock,
  removeManager,
  saveBlock,
  saveCategory,
  saveDelivery,
  saveMenuItem,
  savePage,
  storeDocumentFile,
  saveProduct,
  saveShop,
  sendTestMail,
  setOrderStatus,
} from "@/lib/siya/api";
import { BLOCK_LABEL, BLOCK_TYPES, ORDER_STATUSES, money, statusLabel, type BlockType } from "@/lib/siya/format";
import { emailError, formatRuPhone, normalizeEmail, normalizeRuPhone, phoneError } from "@/lib/siya/contact";
import { ImageField } from "@/components/siya/image-field";
import { NightToggle } from "@/components/siya/night";
import { PhoneInput } from "@/components/siya/phone-input";
import type { Storefront } from "@/lib/siya/types";
import { themeVars } from "@/lib/siya/types";

const SECTIONS = [
  ["overview", "Сводка"],
  ["home", "Главная"],
  ["products", "Товары"],
  ["orders", "Заказы"],
  ["chat", "Чат"],
  ["users", "Пользователи"],
  ["pages", "Страницы"],
  ["menu", "Меню"],
  ["delivery", "Доставка"],
  ["design", "Дизайн"],
  ["payment", "Оплата"],
  ["staff", "Менеджеры"],
  ["settings", "Настройки"],
] as const;

type Section = (typeof SECTIONS)[number][0];

const field = "mt-1 h-11 w-full rounded-xl border border-ink/15 bg-surface px-3 text-sm";

function message(reason: unknown) {
  return reason instanceof Error ? reason.message : "Не получилось";
}

export function AdminApp({ section, id }: { section: string; id: string }) {
  const current = SECTIONS.some((item) => item[0] === section) ? (section as Section) : "overview";
  const [role, setRole] = useState<string | null>(null);
  const [error, setError] = useState("");
  const navigate = useNavigate();

  useEffect(() => {
    getMe()
      .then((profile) => setRole(profile.role))
      .catch((reason: unknown) => setError(message(reason)));
  }, []);

  if (error) return <p className="p-8 text-primary">{error}</p>;
  if (!role) return <p className="p-8 text-muted">Открываем панель…</p>;
  if (role === "customer") {
    return (
      <div className="mx-auto max-w-lg px-4 py-16">
        <h1 className="font-display text-4xl">Это панель магазина</h1>
        <p className="mt-3 text-muted">Сюда заходят владелец и менеджеры. Покупательский чат живёт в заказе.</p>
        <Link to="/account" className="mt-6 inline-flex h-11 items-center rounded-full bg-primary px-5 text-sm text-on-primary">
          В кабинет
        </Link>
      </div>
    );
  }

  const ownerOnly = new Set<Section>(["payment", "staff", "settings", "design"]);
  const visible = SECTIONS.filter((item) => role === "owner" || !ownerOnly.has(item[0]));

  return (
    <div className="min-h-screen bg-canvas text-ink md:grid md:grid-cols-[220px_1fr]">
      <aside className="border-b border-ink/10 md:border-b-0 md:border-r">
        <Link to="/" className="flex items-center gap-3 px-4 py-4">
          <img src="/brand/siya-logo.jpg" alt="" className="h-10 w-10 rounded-lg object-cover" />
          <span className="font-display text-2xl">SIYA</span>
        </Link>
        <nav className="flex gap-2 overflow-x-auto px-3 pb-3 md:flex-col md:px-3">
          {visible.map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => navigate({ to: "/admin", search: { section: key, id: "" } })}
              className={`h-10 shrink-0 rounded-full px-3 text-left text-sm ${current === key ? "bg-primary text-on-primary" : "hover:bg-ink/5"}`}
            >
              {label}
            </button>
          ))}
          <NightToggle />
        </nav>
      </aside>
      <div className="px-4 py-6 md:px-8">
        {role === "owner" ? <MailAlert onOpen={() => navigate({ to: "/admin", search: { section: "settings", id: "" } })} /> : null}
        {current === "overview" ? <Overview /> : null}
        {current === "home" ? <HomeEditor /> : null}
        {current === "products" ? <Products id={id} /> : null}
        {current === "orders" ? <Orders id={id} /> : null}
        {current === "chat" ? <Chats id={id} /> : null}
        {current === "users" ? <Users role={role} /> : null}
        {current === "pages" ? <Pages role={role} /> : null}
        {current === "menu" ? <MenuEditor /> : null}
        {current === "delivery" ? <DeliveryEditor /> : null}
        {current === "design" || current === "payment" || current === "settings" ? <ShopForm part={current} /> : null}
        {current === "staff" ? <Staff /> : null}
      </div>
    </div>
  );
}

function MailAlert({ onOpen }: { onOpen: () => void }) {
  const [alert, setAlert] = useState<{ count: number; detail: string } | null>(null);
  useEffect(() => {
    mailAlerts()
      .then(setAlert)
      .catch(() => {});
  }, []);
  if (!alert?.count) return null;
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/40 bg-primary/10 px-4 py-3 text-sm">
      <p>
        Почта не отправила письма за сутки: {alert.count}.
        {alert.detail ? ` ${alert.detail}` : ""}
      </p>
      <button type="button" className="h-9 rounded-full bg-primary px-4 text-sm text-on-primary" onClick={onOpen}>
        Журнал
      </button>
    </div>
  );
}

function registeredOn(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "дата неизвестна";
  return new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric" }).format(date);
}

const ROLE_LABEL: Record<string, string> = { owner: "Владелец", manager: "Менеджер", customer: "Покупатель" };

function Users({ role }: { role: string }) {
  type Row = {
    userId: string;
    email: string;
    name: string;
    phone: string;
    role: string;
    lastName: string;
    firstName: string;
    middleName: string;
    registeredAt: string;
  };
  const [input, setInput] = useState("");
  const [applied, setApplied] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [self, setSelf] = useState("");
  const [error, setError] = useState("");
  const [confirmId, setConfirmId] = useState("");
  const [deleting, setDeleting] = useState(false);
  const navigate = useNavigate();

  function load(query: string, offset: number) {
    adminUsers({ data: { q: query, offset } })
      .then((result) => {
        setRows((current) => (offset === 0 ? result.users : [...current, ...result.users]));
        setHasMore(result.hasMore);
        setApplied(query);
        setError("");
      })
      .catch((reason: unknown) => setError(message(reason)));
  }

  useEffect(() => {
    getMe().then((profile) => setSelf(profile.userId)).catch(() => setSelf(""));
    load("", 0);
  }, []);

  return (
    <div>
      <h1 className="font-display text-4xl">Пользователи</h1>
      <p className="mt-2 text-sm text-muted">Сначала 50. Поиск по телефону, фамилии, имени и отчеству.</p>
      <form
        className="mt-4 flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          load(input.trim(), 0);
        }}
      >
        <input value={input} onChange={(event) => setInput(event.target.value)} placeholder="Телефон, фамилия, имя или отчество" className={field} />
        <button type="submit" className="h-11 rounded-full bg-primary px-4 text-sm text-on-primary">
          Найти
        </button>
      </form>
      {error ? <p className="mt-3 text-sm text-primary">{error}</p> : null}
      <ul className="mt-6 divide-y divide-ink/10">
        {rows.map((user) => {
          const full = [user.lastName, user.firstName, user.middleName].filter(Boolean).join(" ") || user.name || "Без имени";
          const canDelete = role === "owner" && user.role !== "owner" && user.userId !== self;
          return (
            <li key={user.userId} className="flex flex-wrap items-center gap-3 py-4">
              <div className="min-w-0 flex-1">
                <p>{full}</p>
                <p className="text-sm text-muted">
                  {user.phone || "телефона нет"}
                  {user.email ? ` · ${user.email}` : ""}
                </p>
                <p className="text-sm text-muted">
                  Регистрация {registeredOn(user.registeredAt)} · {ROLE_LABEL[user.role] || user.role}
                </p>
              </div>
              <button
                type="button"
                className="h-10 rounded-full bg-primary px-4 text-sm text-on-primary"
                onClick={() => navigate({ to: "/admin", search: { section: "chat", id: `shop:${user.userId}` } })}
              >
                Написать
              </button>
              {canDelete && confirmId === user.userId ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm">Удалить пользователя? Войти он больше не сможет. Заказы останутся.</span>
                  <button
                    type="button"
                    disabled={deleting}
                    className="h-10 rounded-full bg-primary px-4 text-sm text-on-primary disabled:opacity-40"
                    onClick={() => {
                      setDeleting(true);
                      setError("");
                      deleteAccount({ data: user.userId })
                        .then(() => {
                          setConfirmId("");
                          load(applied, 0);
                        })
                        .catch((reason: unknown) => setError(message(reason)))
                        .finally(() => setDeleting(false));
                    }}
                  >
                    {deleting ? "Удаляем…" : "Подтвердить удаление"}
                  </button>
                  <button type="button" disabled={deleting} className="h-10 rounded-full px-3 text-sm" onClick={() => setConfirmId("")}>
                    Отмена
                  </button>
                </div>
              ) : null}
              {canDelete && confirmId !== user.userId ? (
                <button
                  type="button"
                  className="h-10 rounded-full border border-primary px-4 text-sm text-primary"
                  onClick={() => setConfirmId(user.userId)}
                >
                  Удалить пользователя
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {rows.length === 0 ? <p className="mt-4 text-sm text-muted">Никого не нашли.</p> : null}
      {hasMore ? (
        <button type="button" className="mt-4 h-11 rounded-full border border-ink/15 px-4 text-sm" onClick={() => load(applied, rows.length)}>
          Показать ещё
        </button>
      ) : null}
    </div>
  );
}

function Overview() {
  const [stats, setStats] = useState<{ fresh: number; low: number; unread: number } | null>(null);
  useEffect(() => {
    adminOverview().then(setStats).catch(() => setStats(null));
  }, []);
  const cards = [
    ["Новые заказы", stats?.fresh ?? "—"],
    ["Непрочитанный чат", stats?.unread ?? "—"],
    ["Нулевой остаток", stats?.low ?? "—"],
  ];
  return (
    <div>
      <h1 className="font-display text-4xl">Сводка</h1>
      <div className="mt-6 grid gap-4 md:grid-cols-3">
        {cards.map(([label, value]) => (
          <article key={label} className="rounded-card bg-surface p-5">
            <p className="text-sm text-muted">{label}</p>
            <p className="mt-2 font-display text-5xl tabular-nums">{value}</p>
          </article>
        ))}
      </div>
    </div>
  );
}

function HomeEditor() {
  const [data, setData] = useState<Storefront | null>(null);
  const [error, setError] = useState("");
  const reload = () => getStorefront().then(setData).catch((reason: unknown) => setError(message(reason)));
  useEffect(() => {
    reload();
  }, []);
  if (!data) return <p className="text-muted">{error || "Загружаем блоки…"}</p>;
  return (
    <div style={themeVars(data.settings)} className="theme">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-4xl">Главная</h1>
        <select
          className="h-11 rounded-full border border-ink/15 bg-surface px-3 text-sm"
          defaultValue=""
          onChange={(event) => {
            const type = event.target.value as BlockType;
            if (!type) return;
            event.target.value = "";
            saveBlock({ data: { type, props: {}, visible: true } })
              .then(reload)
              .catch((reason: unknown) => setError(message(reason)));
          }}
        >
          <option value="">Добавить блок</option>
          {BLOCK_TYPES.map((type) => (
            <option key={type} value={type}>
              {BLOCK_LABEL[type]}
            </option>
          ))}
        </select>
      </div>
      {error ? <p className="mt-3 text-sm text-primary">{error}</p> : null}
      <div className="mt-6 space-y-4">
        {data.blocks.map((block) => (
          <article key={block.id} className="rounded-card border border-ink/10 bg-surface p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-2xl">{BLOCK_LABEL[block.type as BlockType] || block.type}</h2>
              <button type="button" className="ml-auto h-10 rounded-full px-3 text-sm" onClick={() => moveBlock({ data: { id: block.id, dir: -1 } }).then(reload)}>
                Выше
              </button>
              <button type="button" className="h-10 rounded-full px-3 text-sm" onClick={() => moveBlock({ data: { id: block.id, dir: 1 } }).then(reload)}>
                Ниже
              </button>
              <button type="button" className="h-10 rounded-full px-3 text-sm text-primary" onClick={() => deleteBlock({ data: block.id }).then(reload)}>
                Удалить
              </button>
            </div>
            <BlockForm
              id={block.id}
              type={block.type}
              visible={block.visible}
              props={block.props}
              categories={data.categories}
              products={data.products}
              onSaved={reload}
            />
          </article>
        ))}
      </div>
    </div>
  );
}

function textOf(props: Record<string, unknown>, key: string) {
  return typeof props[key] === "string" ? (props[key] as string) : "";
}

function idList(props: Record<string, unknown>, key: string) {
  const value = props[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

type BlockItem = { title: string; text: string; name: string; city: string; q: string; a: string };

function itemsOf(props: Record<string, unknown>): BlockItem[] {
  if (!Array.isArray(props.items)) return [];
  return props.items.map((item) => {
    const row = item && typeof item === "object" && !Array.isArray(item) ? (item as Record<string, unknown>) : {};
    const pick = (key: string) => (typeof row[key] === "string" ? row[key] : "");
    return { title: pick("title"), text: pick("text"), name: pick("name"), city: pick("city"), q: pick("q"), a: pick("a") };
  });
}

function BlockForm({
  id,
  type,
  visible,
  props,
  categories,
  products,
  onSaved,
}: {
  id: string;
  type: string;
  visible: boolean;
  props: Record<string, unknown>;
  categories: Storefront["categories"];
  products: Storefront["products"];
  onSaved: () => void;
}) {
  const [shown, setShown] = useState(visible);
  const [error, setError] = useState("");
  const [eyebrow, setEyebrow] = useState(textOf(props, "eyebrow"));
  const [title, setTitle] = useState(textOf(props, "title"));
  const [text, setText] = useState(textOf(props, "text"));
  const [button, setButton] = useState(textOf(props, "button"));
  const [href, setHref] = useState(textOf(props, "href"));
  const [image, setImage] = useState(textOf(props, "image"));
  const [side, setSide] = useState(textOf(props, "side") || "right");
  const [items, setItems] = useState<BlockItem[]>(itemsOf(props));
  const [categoryIds, setCategoryIds] = useState(idList(props, "categoryIds"));
  const [productIds, setProductIds] = useState(idList(props, "productIds"));
  const box = "h-11 w-full rounded-xl border border-ink/15 bg-canvas px-3 text-sm";
  const area = "min-h-24 w-full rounded-xl border border-ink/15 bg-canvas px-3 py-2 text-sm";

  function patchItem(index: number, patch: Partial<BlockItem>) {
    setItems(items.map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item)));
  }

  function collected(): Record<string, unknown> {
    if (type === "hero") return { eyebrow, title, text, button, href, image };
    if (type === "benefits") return { title, items: items.map((item) => ({ title: item.title, text: item.text })) };
    if (type === "category_grid") return { title, categoryIds };
    if (type === "product_carousel") return { title, productIds };
    if (type === "banner") return { title, text, button, href, image };
    if (type === "text_image") return { title, text, image, side };
    if (type === "reviews") return { title, items: items.map((item) => ({ name: item.name, city: item.city, text: item.text })) };
    if (type === "faq") return { title, items: items.map((item) => ({ q: item.q, a: item.a })) };
    if (type === "cta") return { title, text, button, href };
    return { title };
  }

  return (
    <form
      className="mt-4 space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        setError("");
        saveBlock({ data: { id, type, props: collected(), visible: shown } })
          .then(onSaved)
          .catch((reason: unknown) => setError(message(reason)));
      }}
    >
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={shown} onChange={(event) => setShown(event.target.checked)} />
        Показывать на сайте
      </label>
      {type === "hero" ? (
        <label className="block text-sm">
          Строка над заголовком
          <input value={eyebrow} onChange={(event) => setEyebrow(event.target.value)} className={`mt-1 ${box}`} />
        </label>
      ) : null}
      <label className="block text-sm">
        Заголовок
        <input value={title} onChange={(event) => setTitle(event.target.value)} className={`mt-1 ${box}`} />
      </label>
      {type === "hero" || type === "banner" || type === "text_image" || type === "cta" ? (
        <label className="block text-sm">
          Текст
          <textarea value={text} onChange={(event) => setText(event.target.value)} className={`mt-1 ${area}`} />
        </label>
      ) : null}
      {type === "hero" || type === "banner" || type === "cta" ? (
        <div className="grid gap-3 md:grid-cols-2">
          <label className="block text-sm">
            Кнопка
            <input value={button} onChange={(event) => setButton(event.target.value)} className={`mt-1 ${box}`} />
          </label>
          <label className="block text-sm">
            Ссылка
            <input value={href} onChange={(event) => setHref(event.target.value)} placeholder="/catalog" className={`mt-1 ${box}`} />
          </label>
        </div>
      ) : null}
      {type === "hero" || type === "banner" || type === "text_image" ? (
        <div className="text-sm">
          <p>Фото</p>
          <div className="mt-2">
            <ImageField value={image ? [image] : []} onChange={(next) => setImage(next[0] ?? "")} edge={1800} />
          </div>
        </div>
      ) : null}
      {type === "text_image" ? (
        <label className="block text-sm">
          Где фото
          <select value={side} onChange={(event) => setSide(event.target.value)} className={`mt-1 ${box}`}>
            <option value="right">Справа</option>
            <option value="left">Слева</option>
          </select>
        </label>
      ) : null}
      {type === "category_grid" ? (
        <fieldset className="space-y-2">
          <legend className="text-sm">Категории</legend>
          <p className="text-sm text-muted">Если ничего не отмечено, на главной будут все.</p>
          {categories.map((category) => (
            <label key={category.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={categoryIds.includes(category.id)}
                onChange={() => setCategoryIds(categoryIds.includes(category.id) ? categoryIds.filter((item) => item !== category.id) : [...categoryIds, category.id])}
              />
              {category.name}
            </label>
          ))}
        </fieldset>
      ) : null}
      {type === "product_carousel" ? (
        <fieldset className="space-y-2">
          <legend className="text-sm">Товары</legend>
          <p className="text-sm text-muted">Если ничего не отмечено, на главной будут все.</p>
          {products.map((product) => (
            <label key={product.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={productIds.includes(product.id)}
                onChange={() => setProductIds(productIds.includes(product.id) ? productIds.filter((item) => item !== product.id) : [...productIds, product.id])}
              />
              {product.name}
            </label>
          ))}
        </fieldset>
      ) : null}
      {type === "benefits" || type === "reviews" || type === "faq" ? (
        <div className="space-y-3">
          {items.map((item, index) => (
            <div key={index} className="space-y-2 rounded-xl border border-ink/10 p-3">
              {type === "benefits" ? (
                <>
                  <input value={item.title} onChange={(event) => patchItem(index, { title: event.target.value })} placeholder="Заголовок пункта" className={box} />
                  <textarea value={item.text} onChange={(event) => patchItem(index, { text: event.target.value })} placeholder="Текст" className={area} />
                </>
              ) : null}
              {type === "reviews" ? (
                <>
                  <div className="grid gap-2 md:grid-cols-2">
                    <input value={item.name} onChange={(event) => patchItem(index, { name: event.target.value })} placeholder="Имя" className={box} />
                    <input value={item.city} onChange={(event) => patchItem(index, { city: event.target.value })} placeholder="Город" className={box} />
                  </div>
                  <textarea value={item.text} onChange={(event) => patchItem(index, { text: event.target.value })} placeholder="Отзыв" className={area} />
                </>
              ) : null}
              {type === "faq" ? (
                <>
                  <input value={item.q} onChange={(event) => patchItem(index, { q: event.target.value })} placeholder="Вопрос" className={box} />
                  <textarea value={item.a} onChange={(event) => patchItem(index, { a: event.target.value })} placeholder="Ответ" className={area} />
                </>
              ) : null}
              <button type="button" className="text-sm text-primary" onClick={() => setItems(items.filter((_, itemIndex) => itemIndex !== index))}>
                Убрать
              </button>
            </div>
          ))}
          <button
            type="button"
            className="h-10 rounded-full border border-ink/15 px-4 text-sm"
            onClick={() => setItems([...items, { title: "", text: "", name: "", city: "", q: "", a: "" }])}
          >
            Добавить пункт
          </button>
        </div>
      ) : null}
      {type === "contacts" ? <p className="text-sm text-muted">Телефон и почта берутся из раздела «Настройки».</p> : null}
      {error ? <p className="text-sm text-primary">{error}</p> : null}
      <button type="submit" className="h-10 rounded-full bg-primary px-4 text-sm text-on-primary">
        Сохранить блок
      </button>
    </form>
  );
}

function Products({ id }: { id: string }) {
  const [products, setProducts] = useState<Storefront["products"]>([]);
  const [categories, setCategories] = useState<Storefront["categories"]>([]);
  const [error, setError] = useState("");
  const navigate = useNavigate();
  const reload = () => {
    adminProducts().then(setProducts).catch((reason: unknown) => setError(message(reason)));
    getStorefront().then((data) => setCategories(data.categories)).catch(() => {});
  };
  useEffect(() => {
    reload();
  }, []);
  const current = products.find((product) => product.id === id);
  return (
    <div className="grid gap-6 lg:grid-cols-[240px_1fr]">
      <div>
        <button type="button" className="h-10 rounded-full bg-primary px-4 text-sm text-on-primary" onClick={() => navigate({ to: "/admin", search: { section: "products", id: "new" } })}>
          Новый товар
        </button>
        <ul className="mt-4 space-y-1">
          {products.map((product) => (
            <li key={product.id}>
              <button type="button" className="w-full rounded-xl px-2 py-2 text-left text-sm hover:bg-ink/5" onClick={() => navigate({ to: "/admin", search: { section: "products", id: product.id } })}>
                {product.name}
              </button>
            </li>
          ))}
        </ul>
        <CategoryForm onSaved={reload} />
      </div>
      {id === "new" || current ? (
        <ProductForm
          key={current?.id || "new"}
          product={current}
          categories={categories}
          onSaved={(saved) => {
            reload();
            navigate({ to: "/admin", search: { section: "products", id: saved } });
          }}
          onDeleted={() => {
            reload();
            navigate({ to: "/admin", search: { section: "products", id: "" } });
          }}
        />
      ) : (
        <p className="text-muted">{error || "Выберите товар или создайте новый."}</p>
      )}
    </div>
  );
}

function CategoryForm({ onSaved }: { onSaved: () => void }) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  return (
    <form
      className="mt-6 space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        saveCategory({ data: { name, slug } }).then(() => {
          setName("");
          setSlug("");
          onSaved();
        });
      }}
    >
      <p className="text-sm">Новая категория</p>
      <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Название" className={field} />
      <input value={slug} onChange={(event) => setSlug(event.target.value)} placeholder="adres" className={field} />
      <button type="submit" className="h-10 rounded-full border border-ink/15 px-4 text-sm">
        Добавить
      </button>
    </form>
  );
}

function ProductForm({
  product,
  categories,
  onSaved,
  onDeleted,
}: {
  product?: Storefront["products"][number];
  categories: Storefront["categories"];
  onSaved: (id: string) => void;
  onDeleted: () => void;
}) {
  const [name, setName] = useState(product?.name ?? "");
  const [slug, setSlug] = useState(product?.slug ?? "");
  const [slugTouched, setSlugTouched] = useState(Boolean(product?.slug));
  const [sku, setSku] = useState(product?.sku ?? "");
  const [short, setShort] = useState(product?.short ?? "");
  const [description, setDescription] = useState(product?.description ?? "");
  const [priceRub, setPriceRub] = useState(product ? String(product.price / 100) : "");
  const [compareRub, setCompareRub] = useState(product?.compareAt ? String(product.compareAt / 100) : "");
  const [stock, setStock] = useState(String(product?.stock ?? 0));
  const [madeToOrder, setMadeToOrder] = useState(product?.madeToOrder ?? false);
  const [status, setStatus] = useState(product?.status ?? "active");
  const [categoryId, setCategoryId] = useState(product?.categoryId ?? "");
  const [images, setImages] = useState(product?.images.map((image) => image.path) ?? []);
  const [attributes, setAttributes] = useState(product?.attributes.map((attr) => `${attr.name} | ${attr.value}`).join("\n") ?? "");
  const [error, setError] = useState("");
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        saveProduct({
          data: {
            id: product?.id,
            name,
            slug,
            sku,
            short,
            description,
            priceRub: Number(priceRub),
            compareRub: compareRub === "" ? null : Number(compareRub),
            stock: Number(stock),
            madeToOrder,
            status,
            categoryId,
            images,
            attributes: attributes
              .split("\n")
              .map((line) => {
                const [attrName, ...rest] = line.split("|");
                return { name: (attrName ?? "").trim(), value: rest.join("|").trim() };
              })
              .filter((attr) => attr.name && attr.value),
          },
        })
          .then((result) => onSaved(result.id))
          .catch((reason: unknown) => setError(message(reason)));
      }}
    >
      <h1 className="font-display text-4xl">{product ? product.name : "Новый товар"}</h1>
      <input
        value={name}
        onChange={(event) => {
          const next = event.target.value;
          setName(next);
          if (!slugTouched) {
            setSlug(
              next
                .trim()
                .toLowerCase()
                .replace(/\s+/g, "-"),
            );
          }
        }}
        placeholder="Название"
        className={field}
      />
      <div className="grid gap-3 md:grid-cols-2">
        <label className="block text-sm">
          Адрес на сайте
          <input
            value={slug}
            onChange={(event) => {
              setSlugTouched(true);
              setSlug(event.target.value);
            }}
            placeholder="Заполнится из названия"
            className={field}
          />
        </label>
        <label className="block text-sm">
          Артикул
          <input value={sku} onChange={(event) => setSku(event.target.value)} placeholder="Можно оставить пустым" className={field} />
        </label>
      </div>
      <textarea value={short} onChange={(event) => setShort(event.target.value)} placeholder="Коротко" className="min-h-20 w-full rounded-xl border border-ink/15 bg-surface p-3 text-sm" />
      <textarea value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Описание" className="min-h-32 w-full rounded-xl border border-ink/15 bg-surface p-3 text-sm" />
      <div className="grid gap-3 md:grid-cols-3">
        <input value={priceRub} onChange={(event) => setPriceRub(event.target.value)} placeholder="Цена, ₽" className={field} />
        <input value={compareRub} onChange={(event) => setCompareRub(event.target.value)} placeholder="Старая цена" className={field} />
        <input value={stock} onChange={(event) => setStock(event.target.value)} placeholder="Остаток" className={field} />
      </div>
      <select value={categoryId} onChange={(event) => setCategoryId(event.target.value)} className={field}>
        <option value="">Без категории</option>
        {categories.map((category) => (
          <option key={category.id} value={category.id}>
            {category.name}
          </option>
        ))}
      </select>
      <select value={status} onChange={(event) => setStatus(event.target.value)} className={field}>
        <option value="active">В продаже</option>
        <option value="draft">Черновик</option>
        <option value="hidden">Скрыт</option>
      </select>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={madeToOrder} onChange={(event) => setMadeToOrder(event.target.checked)} />
        Под заказ
      </label>
      <div className="text-sm">
        <p>Фото товара</p>
        <div className="mt-2">
          <ImageField value={images} onChange={setImages} multiple max={6} />
        </div>
      </div>
      <label className="block text-sm">
        Характеристики
        <textarea
          value={attributes}
          onChange={(event) => setAttributes(event.target.value)}
          placeholder={"Мощность | 50 Вт\nПустое поле убирает характеристики"}
          className="mt-1 min-h-24 w-full rounded-xl border border-ink/15 bg-surface p-3 text-sm"
        />
      </label>
      {error ? <p className="text-sm text-primary">{error}</p> : null}
      <div className="flex gap-2">
        <button type="submit" className="h-11 rounded-full bg-primary px-5 text-sm text-on-primary">
          Сохранить
        </button>
        {product ? (
          <button
            type="button"
            className="h-11 rounded-full px-4 text-sm text-primary"
            onClick={() => deleteProduct({ data: product.id }).then(onDeleted).catch((reason: unknown) => setError(message(reason)))}
          >
            Удалить
          </button>
        ) : null}
      </div>
    </form>
  );
}

function Orders({ id }: { id: string }) {
  const [orders, setOrders] = useState<{ id: string; number: string; status: string; customer_name: string; total: number }[]>([]);
  const navigate = useNavigate();
  useEffect(() => {
    adminOrders().then(setOrders).catch(() => setOrders([]));
  }, [id]);
  return (
    <div className="grid gap-6 lg:grid-cols-[280px_1fr]">
      <div>
        <h1 className="font-display text-4xl">Заказы</h1>
        <ul className="mt-4">
          {orders.map((order) => (
            <li key={order.id}>
              <button type="button" className="flex w-full justify-between py-3 text-left text-sm" onClick={() => navigate({ to: "/admin", search: { section: "orders", id: order.id } })}>
                <span>
                  {order.number}
                  <span className="block text-muted">{order.customer_name}</span>
                </span>
                <span>{statusLabel(order.status)}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {id ? <OrderDesk id={id} /> : <p className="text-muted">Выберите заказ, чтобы сменить статус и открыть его чат.</p>}
    </div>
  );
}

function OrderDesk({ id }: { id: string }) {
  const [payload, setPayload] = useState<Awaited<ReturnType<typeof getOrder>> | null>(null);
  const reload = () => getOrder({ data: id }).then(setPayload).catch(() => setPayload(null));
  useEffect(() => {
    reload();
  }, [id]);
  if (!payload?.order) return <p className="text-muted">Открываем…</p>;
  const order = payload.order;
  return (
    <div className="space-y-4">
      <h2 className="font-display text-3xl">{order.number}</h2>
      <p className="text-sm text-muted">
        {order.customer_name} · {order.customer_phone} · {money(order.total)}
      </p>
      <select
        value={order.status}
        className={field}
        onChange={(event) => setOrderStatus({ data: { orderId: order.id, status: event.target.value } }).then(reload)}
      >
        {ORDER_STATUSES.map((status) => (
          <option key={status} value={status}>
            {statusLabel(status)}
          </option>
        ))}
      </select>
      <OrderChat orderId={order.id} />
    </div>
  );
}

function Chats({ id }: { id: string }) {
  const [rows, setRows] = useState<{ ref: string; number: string; customer_name: string; last_body: string | null; unread: boolean }[]>([]);
  const navigate = useNavigate();
  useEffect(() => {
    adminChats().then(setRows).catch(() => setRows([]));
  }, [id]);
  const shopUserId = id.startsWith("shop:") ? id.slice(5) : "";
  return (
    <div className="grid gap-6 lg:grid-cols-[280px_1fr]">
      <div>
        <h1 className="font-display text-4xl">Чат</h1>
        <ul className="mt-4">
          {rows.map((row) => (
            <li key={row.ref}>
              <button type="button" className="w-full py-3 text-left text-sm" onClick={() => navigate({ to: "/admin", search: { section: "chat", id: row.ref } })}>
                <span className="flex justify-between">
                  {row.number}
                  {row.unread ? <span className="text-primary">новое</span> : null}
                </span>
                <span className="block text-muted">{row.customer_name}</span>
                <span className="block truncate text-muted">{row.last_body}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {shopUserId ? (
        <ShopChat userId={shopUserId} />
      ) : id ? (
        <OrderChat orderId={id} />
      ) : (
        <p className="text-muted">Выберите переписку. «Без заказа» — вопрос в магазин, номер — чат сделки.</p>
      )}
    </div>
  );
}

type PageRow = { id: string; slug: string; title: string; body: string; status: string; filePath: string; fileName: string };

function Pages({ role }: { role: string }) {
  const [pages, setPages] = useState<PageRow[]>([]);
  const [current, setCurrent] = useState("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const reload = () => adminPages().then(setPages).catch((reason: unknown) => setError(message(reason)));
  useEffect(() => {
    reload();
  }, []);
  const page = pages.find((item) => item.id === current);
  const visible = pages.filter((item) => `${item.title} ${item.slug}`.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div className="grid gap-6 lg:grid-cols-[260px_1fr]">
      <div>
        <div className="flex items-center justify-between gap-2">
          <h1 className="font-display text-4xl">Страницы</h1>
        </div>
        {role === "owner" ? (
          <button type="button" className="mt-4 h-10 rounded-full bg-primary px-4 text-sm text-on-primary" onClick={() => setCurrent("new")}>
            Новый раздел
          </button>
        ) : null}
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Найти раздел" className={field} />
        {error ? <p className="mt-3 text-sm text-primary">{error}</p> : null}
        <ul className="mt-3">
          {visible.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className={`w-full rounded-xl px-2 py-2 text-left text-sm ${current === item.id ? "bg-ink/5" : "hover:bg-ink/5"}`}
                onClick={() => setCurrent(item.id)}
              >
                {item.title}
                <span className="block text-muted">
                  {item.status === "published" ? "на сайте" : "черновик"}
                  {item.filePath ? " · файл" : ""}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {current === "new" || page ? (
        <PageForm
          key={page?.id || "new"}
          page={page}
          canDelete={role === "owner"}
          onSaved={(id) => {
            adminPages()
              .then((next) => {
                setPages(next);
                setCurrent(id);
              })
              .catch((reason: unknown) => setError(message(reason)));
          }}
          onDeleted={() => {
            setCurrent("");
            reload();
          }}
        />
      ) : (
        <p className="text-muted">Выберите раздел слева или создайте новый.</p>
      )}
    </div>
  );
}

function PageForm({
  page,
  canDelete,
  onSaved,
  onDeleted,
}: {
  page?: PageRow;
  canDelete: boolean;
  onSaved: (id: string) => void;
  onDeleted: () => void;
}) {
  const [title, setTitle] = useState(page?.title ?? "");
  const [slug, setSlug] = useState(page?.slug ?? "");
  const [slugTouched, setSlugTouched] = useState(Boolean(page?.slug));
  const [body, setBody] = useState(page?.body ?? "");
  const [status, setStatus] = useState(page?.status ?? "published");
  const [filePath, setFilePath] = useState(page?.filePath ?? "");
  const [fileName, setFileName] = useState(page?.fileName ?? "");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const fileDirty = filePath !== (page?.filePath ?? "");
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        savePage({ data: { id: page?.id, title, slug, body, status, filePath, fileName } })
          .then((result) => onSaved(result.id))
          .catch((reason: unknown) => setError(message(reason)));
      }}
    >
      <h2 className="font-display text-3xl">{page ? page.title : "Новый раздел"}</h2>
      <label className="block text-sm">
        Заголовок
        <input
          value={title}
          onChange={(event) => {
            const next = event.target.value;
            setTitle(next);
            if (!slugTouched) setSlug(next.trim().toLowerCase().replace(/\s+/g, "-"));
          }}
          className={field}
          placeholder="Например, Доставка и оплата"
        />
      </label>
      <label className="block text-sm">
        Адрес на сайте
        <input
          value={slug}
          onChange={(event) => {
            setSlugTouched(true);
            setSlug(event.target.value);
          }}
          className={field}
          placeholder="Заполнится из заголовка"
        />
        <span className="mt-1 block text-muted">Откроется как /page/{slug || "адрес"}</span>
      </label>
      <label className="block text-sm">
        Текст
        <textarea value={body} onChange={(event) => setBody(event.target.value)} className="mt-1 min-h-56 w-full rounded-xl border border-ink/15 bg-surface p-3 text-sm" />
      </label>
      <div className="rounded-2xl border border-ink/10 p-3 text-sm">
        <p>Оригинал для скачивания</p>
        {filePath ? (
          <p className="mt-2 flex flex-wrap items-center gap-3">
            <a href={filePath} className="text-primary" download={fileName || true}>
              {fileName || "Скачать"}
            </a>
            <button
              type="button"
              className="text-primary"
              onClick={() => {
                setFilePath("");
                setFileName("");
              }}
            >
              Убрать
            </button>
          </p>
        ) : (
          <p className="mt-1 text-muted">PDF, DOC или DOCX, до 8 МБ.</p>
        )}
        {fileDirty ? <p className="mt-2 text-muted">Нажмите «Сохранить», чтобы изменение попало на сайт.</p> : null}
        <label className="mt-3 inline-flex h-10 cursor-pointer items-center rounded-full border border-ink/15 px-4">
          {busy ? "Загружаем…" : filePath ? "Заменить файл" : "Выбрать файл"}
          <input
            type="file"
            accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            className="sr-only"
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              setBusy(true);
              setError("");
              const reader = new FileReader();
              reader.onerror = () => {
                setBusy(false);
                setError("Файл не прочитался");
              };
              reader.onload = () => {
                storeDocumentFile({ data: { dataUrl: String(reader.result || ""), name: file.name } })
                  .then((saved) => {
                    setFilePath(saved.path);
                    setFileName(saved.name);
                  })
                  .catch((reason: unknown) => setError(message(reason)))
                  .finally(() => setBusy(false));
              };
              reader.readAsDataURL(file);
            }}
          />
        </label>
      </div>
      <label className="block text-sm">
        Публикация
        <select value={status} onChange={(event) => setStatus(event.target.value)} className={field}>
          <option value="published">На сайте</option>
          <option value="draft">Черновик, скрыт</option>
        </select>
      </label>
      {error ? <p className="text-sm text-primary">{error}</p> : null}
      <div className="flex gap-2">
        <button type="submit" className="h-11 rounded-full bg-primary px-5 text-sm text-on-primary" disabled={busy}>
          Сохранить
        </button>
        {page && canDelete ? (
          confirm ? (
            <button type="button" className="h-11 px-4 text-sm text-primary" onClick={() => deletePage({ data: page.id }).then(onDeleted).catch((reason: unknown) => setError(message(reason)))}>
              Точно удалить
            </button>
          ) : (
            <button type="button" className="h-11 px-4 text-sm text-primary" onClick={() => setConfirm(true)}>
              Удалить
            </button>
          )
        ) : null}
      </div>
    </form>
  );
}

function MenuEditor() {
  const [data, setData] = useState<Storefront | null>(null);
  const [tab, setTab] = useState<"header" | "footer">("header");
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [columnId, setColumnId] = useState("");
  const [error, setError] = useState("");
  const reload = () => getStorefront().then(setData).catch((reason: unknown) => setError(message(reason)));
  useEffect(() => {
    reload();
  }, []);
  if (!data) return <p className="text-muted">Загружаем меню…</p>;
  const items = data.menuFlat.filter((item) => item.code === tab).sort((a, b) => a.position - b.position);
  const columns = items.filter((item) => !item.parentId);
  const linksOf = (parentId: string) => items.filter((item) => item.parentId === parentId);
  return (
    <div>
      <h1 className="font-display text-4xl">Меню</h1>
      <p className="mt-2 max-w-xl text-sm text-muted">
        Шапка — ссылки у логотипа. Подвал — колонки, внутри них ссылки. Опубликованная страница, которой нет в меню, сама появляется в шапке и в колонке «Клиентам».
      </p>
      {error ? <p className="mt-3 text-sm text-primary">{error}</p> : null}
      <div className="mt-4 flex gap-2">
        {(["header", "footer"] as const).map((code) => (
          <button
            key={code}
            type="button"
            className={`h-10 rounded-full px-4 text-sm ${tab === code ? "bg-primary text-on-primary" : "border border-ink/15"}`}
            onClick={() => setTab(code)}
          >
            {code === "header" ? "Шапка" : "Подвал"}
          </button>
        ))}
      </div>
      <div className="mt-4 space-y-3">
        {tab === "header"
          ? items.map((item, index) => (
              <MenuItemRow key={item.id} item={item} first={index === 0} last={index === items.length - 1} onChanged={reload} />
            ))
          : columns.map((column, index) => (
              <div key={column.id} className="rounded-2xl border border-ink/10 p-3">
                <MenuItemRow item={column} column first={index === 0} last={index === columns.length - 1} onChanged={reload} />
                <div className="mt-2 space-y-2 pl-4">
                  {linksOf(column.id).map((link, linkIndex, links) => (
                    <MenuItemRow key={link.id} item={link} first={linkIndex === 0} last={linkIndex === links.length - 1} onChanged={reload} />
                  ))}
                </div>
              </div>
            ))}
      </div>
      <form
        className="mt-6 grid gap-3 md:grid-cols-4"
        onSubmit={(event) => {
          event.preventDefault();
          const parentId = tab === "footer" ? columnId : "";
          saveMenuItem({ data: { code: tab, parentId, label, url: parentId || tab === "header" ? url : "", visible: true } })
            .then(() => {
              setLabel("");
              setUrl("");
              reload();
            })
            .catch((reason: unknown) => setError(message(reason)));
        }}
      >
        {tab === "footer" ? (
          <select value={columnId} onChange={(event) => setColumnId(event.target.value)} className={field}>
            <option value="">Новая колонка</option>
            {columns.map((column) => (
              <option key={column.id} value={column.id}>
                В колонку «{column.label}»
              </option>
            ))}
          </select>
        ) : null}
        <input value={label} onChange={(event) => setLabel(event.target.value)} placeholder="Подпись" className={field} />
        {tab === "header" || columnId ? (
          <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="/catalog или /page/адрес" className={field} />
        ) : null}
        <button type="submit" className="h-11 rounded-full bg-primary text-sm text-on-primary">
          Добавить
        </button>
      </form>
    </div>
  );
}

function MenuItemRow({
  item,
  column,
  first,
  last,
  onChanged,
}: {
  item: Storefront["menuFlat"][number];
  column?: boolean;
  first: boolean;
  last: boolean;
  onChanged: () => void;
}) {
  const [label, setLabel] = useState(item.label);
  const [url, setUrl] = useState(item.href);
  const [confirm, setConfirm] = useState(false);
  const dirty = label.trim() !== item.label || (!column && url.trim() !== item.href);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input value={label} onChange={(event) => setLabel(event.target.value)} className={`${field} mt-0 min-w-40 flex-1`} />
      {column ? null : (
        <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="Адрес" className={`${field} mt-0 min-w-48 flex-1`} />
      )}
      <button type="button" className="h-10 px-2 text-sm text-muted disabled:opacity-30" disabled={first} onClick={() => moveMenuItem({ data: { id: item.id, dir: -1 } }).then(onChanged)}>
        Выше
      </button>
      <button type="button" className="h-10 px-2 text-sm text-muted disabled:opacity-30" disabled={last} onClick={() => moveMenuItem({ data: { id: item.id, dir: 1 } }).then(onChanged)}>
        Ниже
      </button>
      {dirty ? (
        <button
          type="button"
          className="h-10 rounded-full bg-primary px-4 text-sm text-on-primary"
          onClick={() =>
            saveMenuItem({
              data: {
                id: item.id,
                code: item.code,
                parentId: item.parentId ?? "",
                label,
                url: !column && url.trim() !== item.href ? url.trim() : item.url,
                pageId: !column && url.trim() !== item.href ? "" : (item.pageId ?? ""),
                visible: item.visible,
              },
            }).then(onChanged)
          }
        >
          Сохранить
        </button>
      ) : null}
      {confirm ? (
        <button type="button" className="h-10 text-sm text-primary" onClick={() => deleteMenuItem({ data: item.id }).then(onChanged)}>
          {column ? "Удалить колонку" : "Точно удалить"}
        </button>
      ) : (
        <button type="button" className="h-10 text-sm text-primary" onClick={() => setConfirm(true)}>
          Удалить
        </button>
      )}
    </div>
  );
}

function DeliveryEditor() {
  const [rows, setRows] = useState<Storefront["delivery"]>([]);
  const [name, setName] = useState("");
  const [eta, setEta] = useState("");
  const [price, setPrice] = useState("0");
  const [editing, setEditing] = useState("");
  const [draftName, setDraftName] = useState("");
  const [draftEta, setDraftEta] = useState("");
  const [draftPrice, setDraftPrice] = useState("0");
  const [confirmId, setConfirmId] = useState("");
  const [error, setError] = useState("");
  const reload = () => getStorefront().then((data) => setRows(data.delivery)).catch((reason: unknown) => setError(message(reason)));
  useEffect(() => {
    reload();
  }, []);

  function startEdit(method: Storefront["delivery"][number]) {
    setEditing(method.id);
    setConfirmId("");
    setDraftName(method.name);
    setDraftEta(method.eta);
    setDraftPrice(String(method.price / 100));
  }

  return (
    <div>
      <h1 className="font-display text-4xl">Доставка</h1>
      {error ? <p className="mt-3 text-sm text-primary">{error}</p> : null}
      <ul className="mt-4 space-y-3">
        {rows.map((method) => (
          <li key={method.id} className="rounded-xl bg-surface px-4 py-3 text-sm">
            {editing === method.id ? (
              <form
                className="grid gap-2 md:grid-cols-[1fr_1fr_8rem_auto_auto]"
                onSubmit={(event) => {
                  event.preventDefault();
                  setError("");
                  saveDelivery({
                    data: { id: method.id, name: draftName, eta: draftEta, priceRub: Number(draftPrice), active: method.active },
                  })
                    .then(() => {
                      setEditing("");
                      reload();
                    })
                    .catch((reason: unknown) => setError(message(reason)));
                }}
              >
                <input value={draftName} onChange={(event) => setDraftName(event.target.value)} className={field} />
                <input value={draftEta} onChange={(event) => setDraftEta(event.target.value)} className={field} />
                <input value={draftPrice} onChange={(event) => setDraftPrice(event.target.value)} className={field} />
                <button type="submit" className="h-11 rounded-full bg-primary px-4 text-sm text-on-primary">
                  Сохранить
                </button>
                <button type="button" className="h-11 rounded-full px-3 text-sm" onClick={() => setEditing("")}>
                  Отмена
                </button>
              </form>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span>
                  {method.name}
                  <span className="block text-muted">
                    {method.eta} · {money(method.price)}
                    {method.active ? "" : " · скрыт"}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  <button type="button" className="h-10 rounded-full px-3 text-sm" onClick={() => startEdit(method)}>
                    Изменить
                  </button>
                  {confirmId === method.id ? (
                    <>
                      <button
                        type="button"
                        className="h-10 rounded-full bg-primary px-4 text-sm text-on-primary"
                        onClick={() => {
                          setError("");
                          deleteDelivery({ data: method.id })
                            .then(() => {
                              setConfirmId("");
                              reload();
                            })
                            .catch((reason: unknown) => setError(message(reason)));
                        }}
                      >
                        Подтвердить удаление
                      </button>
                      <button type="button" className="h-10 px-3 text-sm" onClick={() => setConfirmId("")}>
                        Отмена
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="h-10 rounded-full border border-primary px-3 text-sm text-primary"
                      onClick={() => {
                        setConfirmId(method.id);
                        setEditing("");
                      }}
                    >
                      Удалить
                    </button>
                  )}
                  <button
                    type="button"
                    className="h-10 rounded-full px-3 text-sm"
                    onClick={() =>
                      saveDelivery({
                        data: { id: method.id, name: method.name, eta: method.eta, priceRub: method.price / 100, active: !method.active },
                      })
                        .then(reload)
                        .catch((reason: unknown) => setError(message(reason)))
                    }
                  >
                    {method.active ? "Скрыть" : "Включить"}
                  </button>
                </span>
              </div>
            )}
          </li>
        ))}
      </ul>
      <form
        className="mt-6 grid gap-3 md:grid-cols-4"
        onSubmit={(event) => {
          event.preventDefault();
          setError("");
          saveDelivery({ data: { name, eta, priceRub: Number(price), active: true } })
            .then(() => {
              setName("");
              setEta("");
              setPrice("0");
              reload();
            })
            .catch((reason: unknown) => setError(message(reason)));
        }}
      >
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Название" className={field} />
        <input value={eta} onChange={(event) => setEta(event.target.value)} placeholder="Срок" className={field} />
        <input value={price} onChange={(event) => setPrice(event.target.value)} placeholder="Цена, ₽" className={field} />
        <button type="submit" className="h-11 rounded-full bg-primary text-sm text-on-primary">
          Добавить
        </button>
      </form>
    </div>
  );
}

const PALETTE = ["#4A1222", "#6B1D32", "#8E2F45", "#2C0E16", "#1C1416", "#C4A484", "#A68462", "#E8D5C4", "#F6F1EA", "#FFFFFF"];

function pickerHex(value: string) {
  const match = value.trim().match(/^#?([0-9a-fA-F]{6})$/);
  return match ? `#${match[1]}` : "#4A1222";
}

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <div className="text-sm">
      <p>{label}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {PALETTE.map((color) => {
          const selected = value.trim().toLowerCase() === color.toLowerCase();
          return (
            <button
              key={color}
              type="button"
              title={color}
              aria-label={color}
              onClick={() => onChange(color)}
              className={`h-8 w-8 rounded-full border ${selected ? "border-ink ring-2 ring-ink/30" : "border-ink/20"}`}
              style={{ background: color }}
            />
          );
        })}
      </div>
      <div className="mt-2 flex items-center gap-2">
        <input
          type="color"
          value={pickerHex(value)}
          onChange={(event) => onChange(event.target.value.toUpperCase())}
          className="h-11 w-14 shrink-0 cursor-pointer rounded-xl border border-ink/15 bg-surface p-1"
          aria-label={`${label}, выбор цвета`}
        />
        <input
          value={value}
          onChange={(event) => onChange(event.target.value)}
          spellCheck={false}
          placeholder="#4A1222"
          className="h-11 w-full rounded-xl border border-ink/15 bg-surface px-3 font-mono text-sm uppercase"
        />
      </div>
    </div>
  );
}

function ShopForm({ part }: { part: "design" | "payment" | "settings" }) {
  const [shop, setShop] = useState<Awaited<ReturnType<typeof adminSettings>>["shop"]>(null);
  const [secret, setSecret] = useState("");
  const [yandexKey, setYandexKey] = useState("");
  const [smtpPass, setSmtpPass] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [note, setNote] = useState("");
  const [testing, setTesting] = useState(false);
  const [logs, setLogs] = useState<{ id: string; kind: string; recipient: string; status: string; detail: string; createdAt: string }[]>([]);
  const reloadLogs = () => {
    if (part !== "settings") return;
    mailLogs()
      .then(setLogs)
      .catch(() => {});
  };
  useEffect(() => {
    adminSettings().then((result) => setShop(result.shop)).catch((reason: unknown) => setError(message(reason)));
    reloadLogs();
  }, []);
  if (!shop) return <p className="text-muted">{error || "Загружаем настройки…"}</p>;
  return (
    <form
      className="theme max-w-xl space-y-3"
      style={themeVars({
        name: shop.name,
        email: shop.email,
        phone: shop.phone,
        legalName: shop.legalName,
        inn: shop.inn,
        ogrn: shop.ogrn,
        legalAddress: shop.legalAddress,
        logo: shop.logo,
        colorPrimary: shop.colorPrimary,
        colorText: shop.colorText,
        colorBg: shop.colorBg,
        paymentsLive: shop.secretSet,
      })}
      onSubmit={(event) => {
        event.preventDefault();
        setSaved(false);
        setNote("");
        setError("");
        const nextShop = { ...shop };
        if (part === "settings") {
          const phoneProblem = phoneError(shop.phone);
          const mailProblem = emailError(shop.email);
          if (mailProblem) {
            setError(mailProblem);
            return;
          }
          if (phoneProblem) {
            setError(phoneProblem);
            return;
          }
          nextShop.email = normalizeEmail(shop.email) as string;
          nextShop.phone = formatRuPhone(normalizeRuPhone(shop.phone) as string);
          nextShop.smtpHost = "smtp.yandex.ru";
          nextShop.smtpPort = 465;
          if (nextShop.smtpUser) {
            const smtpProblem = emailError(nextShop.smtpUser);
            if (smtpProblem) {
              setError(smtpProblem);
              return;
            }
            nextShop.smtpUser = normalizeEmail(nextShop.smtpUser) as string;
          }
          setShop(nextShop);
        }
        saveShop({
          data: {
            ...nextShop,
            secret,
            touchSecret: part === "payment" && secret.length > 0,
            yandexKey,
            touchYandex: part === "payment" && yandexKey.length > 0,
            yandexSandbox: shop.yandexSandbox,
            smtpPass,
            touchSmtp: part === "settings" && smtpPass.length > 0,
          },
        })
          .then(() => setSaved(true))
          .catch((reason: unknown) => setError(message(reason)));
      }}
    >
      <h1 className="font-display text-4xl">{part === "design" ? "Дизайн" : part === "payment" ? "Оплата" : "Настройки"}</h1>
      {part === "design" ? (
        <>
          <ImageField
            value={shop.logo ? [shop.logo] : []}
            onChange={(next) => setShop({ ...shop, logo: next[0] ?? "" })}
            edge={640}
          />
          <ColorField label="Основной цвет" value={shop.colorPrimary} onChange={(colorPrimary) => setShop({ ...shop, colorPrimary })} />
          <ColorField label="Текст" value={shop.colorText} onChange={(colorText) => setShop({ ...shop, colorText })} />
          <ColorField label="Фон" value={shop.colorBg} onChange={(colorBg) => setShop({ ...shop, colorBg })} />
        </>
      ) : null}
      {part === "payment" ? (
        <>
          <p className="text-sm text-muted">Пока оба ключа пустые, покупатель видит тестовую оплату. Она ничего не списывает. Если заполнен хотя бы один сервис, его кнопка появляется на странице заказа.</p>
          <input value={shop.shopId} onChange={(event) => setShop({ ...shop, shopId: event.target.value })} placeholder="shopId ЮKassa" className={field} />
          <input value={secret} onChange={(event) => setSecret(event.target.value)} placeholder={shop.secretSet ? "Секрет ЮKassa уже сохранён" : "Секретный ключ ЮKassa"} className={field} />
          <input value={yandexKey} onChange={(event) => setYandexKey(event.target.value)} placeholder={shop.yandexSet ? "Ключ Яндекс Пэй уже сохранён" : "API-ключ Яндекс Пэй"} className={field} autoComplete="off" />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={shop.yandexSandbox} onChange={(event) => setShop({ ...shop, yandexSandbox: event.target.checked })} />
            Тестовая среда Яндекс Пэй
          </label>
          <p className="text-sm text-muted">В кабинете Яндекс Пэй, в настройках, укажите Callback URL: https://siya.su/api/pay</p>
        </>
      ) : null}
      {part === "settings" ? (
        <>
          <input value={shop.name} onChange={(event) => setShop({ ...shop, name: event.target.value })} placeholder="Название" className={field} />
          <input value={shop.email} onChange={(event) => setShop({ ...shop, email: event.target.value })} placeholder="Почта" className={field} />
          <PhoneInput value={shop.phone} onChange={(value) => setShop({ ...shop, phone: value })} className={field} />
          <input value={shop.legalName} onChange={(event) => setShop({ ...shop, legalName: event.target.value })} placeholder="ИП или ООО" className={field} />
          <input value={shop.inn} onChange={(event) => setShop({ ...shop, inn: event.target.value })} placeholder="ИНН" className={field} />
          <input value={shop.ogrn} onChange={(event) => setShop({ ...shop, ogrn: event.target.value })} placeholder="ОГРН" className={field} />
          <input value={shop.legalAddress} onChange={(event) => setShop({ ...shop, legalAddress: event.target.value })} placeholder="Юридический адрес" className={field} />
          <p className="pt-2 text-sm text-muted">
            Письма уходят через Яндекс, smtp.yandex.ru, порт 465. В ящике включите пароль приложения: Яндекс ID, раздел «Безопасность», «Пароли приложений», тип «Почта». Обычный пароль входа не подойдёт.
          </p>
          <input value={shop.smtpUser} onChange={(event) => setShop({ ...shop, smtpUser: event.target.value })} placeholder="Ящик, name@yandex.ru" className={field} autoComplete="off" />
          <input value={smtpPass} onChange={(event) => setSmtpPass(event.target.value)} type="password" placeholder={shop.smtpSet ? "Пароль приложения уже сохранён" : "Пароль приложения"} className={field} autoComplete="new-password" />
          <button
            type="button"
            disabled={testing}
            className="h-11 rounded-full border border-ink/15 px-5 text-sm disabled:opacity-40"
            onClick={() => {
              setError("");
              setSaved(false);
              setNote("");
              setTesting(true);
              sendTestMail({ data: { user: shop.smtpUser, pass: smtpPass } })
                .then((result) => {
                  setNote(`Письмо отправлено на ${result.to}. Проверьте входящие и «Спам».`);
                  setShop({ ...shop, smtpHost: "smtp.yandex.ru", smtpPort: 465, smtpUser: result.to, smtpSet: true });
                  setSmtpPass("");
                  reloadLogs();
                })
                .catch((reason: unknown) => setError(message(reason)))
                .finally(() => setTesting(false));
            }}
          >
            {testing ? "Отправляем…" : "Проверить почту"}
          </button>
          <div className="pt-2">
            <p className="text-sm">Журнал почты</p>
            {logs.length ? (
              <ul className="mt-2 space-y-2">
                {logs.map((row) => (
                  <li key={row.id} className="text-sm text-muted">
                    {new Date(row.createdAt).toLocaleString("ru-RU")} · {row.kind === "test" ? "проверка" : "сброс пароля"} · {row.recipient} ·{" "}
                    {row.status === "ok" ? "ушло" : "ошибка"}
                    {row.detail && row.status !== "ok" ? ` · ${row.detail}` : ""}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-muted">Писем ещё не было.</p>
            )}
          </div>
        </>
      ) : null}
      {error ? <p className="text-sm text-primary">{error}</p> : null}
      {note ? <p className="text-sm text-muted">{note}</p> : null}
      {saved ? <p className="text-sm text-muted">Сохранено. Обновите витрину, чтобы увидеть цвета.</p> : null}
      <button type="submit" className="h-11 rounded-full bg-primary px-5 text-sm text-on-primary">
        Сохранить
      </button>
    </form>
  );
}

function Staff() {
  const [emails, setEmails] = useState<string[]>([]);
  const [managers, setManagers] = useState<{ email: string; name: string }[]>([]);
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const reload = () =>
    adminSettings()
      .then((result) => {
        setEmails(result.invites);
        setManagers(result.managers);
      })
      .catch((reason: unknown) => setError(message(reason)));
  useEffect(() => {
    reload();
  }, []);
  return (
    <div className="max-w-lg">
      <h1 className="font-display text-4xl">Менеджеры</h1>
      <p className="mt-2 text-sm text-muted">Приглашение по почте. Когда человек войдёт с этой почтой, он станет менеджером.</p>
      <form
        className="mt-4 flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const problem = emailError(email);
          if (problem) {
            setError(problem);
            return;
          }
          setError("");
          const next = normalizeEmail(email) as string;
          inviteManager({ data: next })
            .then(() => {
              setEmail("");
              reload();
            })
            .catch((reason: unknown) => setError(message(reason)));
        }}
      >
        <input value={email} onChange={(event) => setEmail(event.target.value)} placeholder="почта" className={field} />
        <button type="submit" className="h-11 rounded-full bg-primary px-4 text-sm text-on-primary">
          Пригласить
        </button>
      </form>
      {error ? <p className="mt-3 text-sm text-primary">{error}</p> : null}
      <ul className="mt-6 space-y-2 text-sm">
        {emails.map((item) => (
          <li key={item} className="flex justify-between">
            <span>{item}</span>
            <button type="button" className="text-primary" onClick={() => removeManager({ data: item }).then(reload)}>
              Убрать
            </button>
          </li>
        ))}
        {managers.map((manager) => (
          <li key={manager.email} className="text-muted">
            Уже вошёл: {manager.name || manager.email}
          </li>
        ))}
      </ul>
    </div>
  );
}
