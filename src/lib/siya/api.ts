import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { getSql } from "@/lib/db";
import { authMiddleware } from "@/lib/auth/middleware";
import { asRecord, nid, BLOCK_TYPES, ORDER_STATUSES, type BlockType } from "@/lib/siya/format";
import { emailError, formatRuPhone, normalizeEmail, normalizeRuPhone, parseLoginId, phoneError, phoneFromAuthEmail } from "@/lib/siya/contact";
import { storeDocument, storeJpeg } from "@/lib/siya/files.server";
import { ensureSmtpColumns, reserveTestMail, sealMailPass, sendMail } from "@/lib/siya/mail.server";
import { createYandexPayment, ensurePayColumns, otherPaymentStarted, payKeys, syncOrderPayments } from "@/lib/siya/payments.server";

type Role = "owner" | "manager" | "customer";

type Profile = {
  userId: string;
  email: string;
  name: string;
  phone: string;
  role: Role;
};

type MenuRow = {
  id: string;
  menu_code: string;
  parent_id: string | null;
  label: string;
  page_id: string | null;
  page_slug: string | null;
  url: string;
  position: number;
  is_visible: boolean;
};

function hrefOf(row: { page_slug: string | null; url: string }) {
  if (row.page_slug) return `/page/${row.page_slug}`;
  return row.url || "";
}

async function actor(userId: string): Promise<Profile> {
  const sql = await getSql();
  const users = await sql<{ email: string | null; name: string | null }>`
    select email, name from "user" where id = ${userId}
  `;
  const email = (users[0]?.email ?? "").trim().toLowerCase();
  const name = (users[0]?.name ?? "").trim();
  const phoneAccount = phoneFromAuthEmail(email);
  const profileEmail = phoneAccount ? "" : email;
  const existing = await sql<{ role: Role }>`select role from profiles where user_id = ${userId}`;
  if (!existing[0]) {
    const owners = await sql<{ n: number }>`select count(*)::int as n from profiles where role = 'owner'`;
    const invited = profileEmail
      ? await sql<{ email: string }>`select email from staff_invites where email = ${profileEmail}`
      : [];
    let role: Role = invited[0] ? "manager" : Number(owners[0]?.n ?? 0) === 0 ? "owner" : "customer";
    try {
      await sql`
        insert into profiles (user_id, email, name, phone, role)
        values (${userId}, ${profileEmail}, ${name}, ${phoneAccount ?? ""}, ${role})
      `;
    } catch {
      role = invited[0] ? "manager" : "customer";
      await sql`
        insert into profiles (user_id, email, name, phone, role)
        values (${userId}, ${profileEmail}, ${name}, ${phoneAccount ?? ""}, ${role})
        on conflict (user_id) do nothing
      `;
    }
  } else if (phoneAccount) {
    await sql`
      update profiles
      set phone = case when phone = '' then ${phoneAccount} else phone end,
          name = case when name = '' then ${name} else name end
      where user_id = ${userId}
    `;
  } else if (email) {
    const invited = await sql<{ email: string }>`select email from staff_invites where email = ${email}`;
    if (invited[0] && existing[0].role === "customer") {
      await sql`update profiles set role = 'manager' where user_id = ${userId}`;
    }
    await sql`
      update profiles
      set email = ${email},
          name = case when name = '' then ${name} else name end
      where user_id = ${userId}
    `;
  }
  const rows = await sql<Profile>`
    select user_id as "userId", email, name, phone, role from profiles where user_id = ${userId}
  `;
  const row = rows[0];
  if (!row) throw new Error("Профиль не создан");
  return row;
}

async function staff(userId: string) {
  const profile = await actor(userId);
  if (profile.role !== "owner" && profile.role !== "manager") throw new Error("Недостаточно прав");
  return profile;
}

async function ownerOnly(userId: string) {
  const profile = await actor(userId);
  if (profile.role !== "owner") throw new Error("Только владелец");
  return profile;
}

type MenuNode = { id: string; label: string; href: string; children: MenuNode[] };

function nest(rows: MenuRow[]) {
  const visible = rows.filter((row) => row.is_visible);
  const childrenOf = (parent: string | null, code: string): MenuNode[] =>
    visible
      .filter((row) => row.menu_code === code && row.parent_id === parent)
      .sort((a, b) => a.position - b.position)
      .map((row) => ({
        id: row.id,
        label: row.label,
        href: hrefOf(row),
        children: childrenOf(row.id, code),
      }));
  return {
    header: childrenOf(null, "header"),
    footer: childrenOf(null, "footer"),
  };
}

async function catalogBundle(activeOnly: boolean) {
  const sql = await getSql();
  const list = await sql<{
    id: string;
    category_id: string | null;
    category_name: string | null;
    category_slug: string | null;
    sku: string;
    slug: string;
    name: string;
    short_description: string;
    description: string;
    price: number;
    compare_at_price: number | null;
    stock: number;
    made_to_order: boolean;
    status: string;
    position: number;
  }>`
    select p.id, p.category_id, c.name as category_name, c.slug as category_slug,
           p.sku, p.slug, p.name, p.short_description, p.description,
           p.price, p.compare_at_price, p.stock, p.made_to_order, p.status, p.position
    from products p
    left join categories c on c.id = p.category_id
    order by p.position, p.name
  `;
  const filtered = activeOnly ? list.filter((item) => item.status === "active") : list;
  const images = await sql<{ id: string; product_id: string; path: string; alt: string; position: number }>`
    select i.id, i.product_id, i.path, i.alt, i.position
    from product_images i
    where ${activeOnly} = false
      or exists (select 1 from products p where p.id = i.product_id and p.status = 'active')
    order by i.position
  `;
  for (const image of images) {
    if (!image.path.startsWith("data:image/")) continue;
    const next = await storeJpeg(image.path);
    if (next === image.path) continue;
    image.path = next;
    await sql`update product_images set path = ${next} where id = ${image.id}`;
  }
  const attrs = await sql<{ product_id: string; name: string; value: string; position: number }>`
    select v.product_id, d.name, v.value, v.position
    from product_attribute_values v
    join attribute_defs d on d.id = v.attribute_id
    where ${activeOnly} = false
      or exists (select 1 from products p where p.id = v.product_id and p.status = 'active')
    order by v.position
  `;
  return filtered.map((product) => ({
    id: product.id,
    categoryId: product.category_id,
    categoryName: product.category_name,
    categorySlug: product.category_slug,
    sku: product.sku,
    slug: product.slug,
    name: product.name,
    short: product.short_description,
    description: product.description,
    price: product.price,
    compareAt: product.compare_at_price,
    stock: product.stock,
    madeToOrder: product.made_to_order,
    status: product.status,
    position: product.position,
    images: images
      .filter((image) => image.product_id === product.id)
      .map((image) => ({ path: image.path, alt: image.alt })),
    attributes: attrs
      .filter((attr) => attr.product_id === product.id)
      .map((attr) => ({ name: attr.name, value: attr.value })),
  }));
}

export const storeImage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((dataUrl: string) => {
    const value = String(dataUrl ?? "");
    if (!value.startsWith("data:image/")) throw new Error("Нужно фото");
    if (value.length > 2_500_000) throw new Error("Фото слишком большое");
    return value;
  })
  .handler(async ({ context, data }) => {
    await staff(context.userId);
    const path = await storeJpeg(data);
    if (path.startsWith("data:")) throw new Error("Фото не сохранилось");
    return { path };
  });

export const storeDocumentFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const raw = input as { dataUrl?: string; name?: string };
    const dataUrl = String(raw.dataUrl ?? "");
    const name = String(raw.name ?? "").slice(0, 120);
    if (!dataUrl.startsWith("data:")) throw new Error("Файл не прочитался");
    if (dataUrl.length > 12_000_000) throw new Error("Файл больше 8 МБ");
    return { dataUrl, name };
  })
  .handler(async ({ context, data }) => {
    await staff(context.userId);
    return storeDocument(data.dataUrl, data.name);
  });

let storefrontCache: { at: number; data: Awaited<ReturnType<typeof loadStorefront>> } | null = null;

function invalidateStorefront() {
  storefrontCache = null;
}

export const getStorefront = createServerFn({ method: "GET" }).handler(async () => {
  if (storefrontCache && Date.now() - storefrontCache.at < 20_000) return storefrontCache.data;
  const data = await loadStorefront();
  storefrontCache = { at: Date.now(), data };
  return data;
});

async function loadStorefront() {
  const sql = await getSql();
  const settingsRows = await sql<{
    name: string;
    email: string;
    phone: string;
    legal_name: string;
    inn: string;
    ogrn: string;
    legal_address: string;
    logo_path: string;
    color_primary: string;
    color_text: string;
    color_bg: string;
    yookassa_shop_id: string;
  }>`
    select name, email, phone, legal_name, inn, ogrn, legal_address, logo_path,
           color_primary, color_text, color_bg, yookassa_shop_id
    from shop_settings where id = 1
  `;
  const settings = settingsRows[0];
  if (settings?.logo_path?.startsWith("data:image/")) {
    const next = await storeJpeg(settings.logo_path);
    if (next !== settings.logo_path) {
      settings.logo_path = next;
      await sql`update shop_settings set logo_path = ${next} where id = 1`;
    }
  }
  const blocks = await sql<{ id: string; type: string; position: number; is_visible: boolean; props: unknown }>`
    select id, type, position, is_visible, props from home_blocks order by position
  `;
  for (const block of blocks) {
    const props = asRecord(block.props);
    const image = props.image;
    if (typeof image !== "string" || !image.startsWith("data:image/")) continue;
    const next = await storeJpeg(image);
    if (next === image) continue;
    props.image = next;
    block.props = props;
    await sql`update home_blocks set props = ${JSON.stringify(props)}::jsonb where id = ${block.id}`;
  }
  const categories = await sql<{
    id: string;
    parent_id: string | null;
    name: string;
    slug: string;
    description: string;
    position: number;
    is_visible: boolean;
  }>`
    select id, parent_id, name, slug, description, position, is_visible
    from categories order by position
  `;
  const menu = await sql<MenuRow>`
    select m.id, m.menu_code, m.parent_id, m.label, m.page_id, p.slug as page_slug,
           m.url, m.position, m.is_visible
    from menu_items m
    left join pages p on p.id = m.page_id
    order by m.position
  `;
  const delivery = await sql<{ id: string; name: string; eta: string; price: number; is_active: boolean; position: number }>`
    select id, name, eta, price, is_active, position from delivery_methods order by position
  `;
  const products = await catalogBundle(true);
  const loosePages = await sql<{ id: string; slug: string; title: string }>`
    select id, slug, title from pages where status = 'published' order by title
  `;
  const linked = new Set(menu.map((row) => row.page_id).filter((id): id is string => Boolean(id)));
  const extra = loosePages
    .filter((page) => !linked.has(page.id))
    .map((page) => ({ id: page.id, label: page.title, href: `/page/${page.slug}`, children: [] as MenuNode[] }));
  const menuTree = nest(menu);
  if (extra.length) {
    menuTree.header.push(...extra);
    const clients = menuTree.footer.find((column) => column.label === "Клиентам") ?? menuTree.footer[0];
    if (clients) clients.children.push(...extra);
    else menuTree.footer.push({ id: "auto-pages", label: "Разделы", href: "", children: extra });
  }
  return {
    settings: settings
      ? {
          name: settings.name,
          email: settings.email,
          phone: settings.phone,
          legalName: settings.legal_name,
          inn: settings.inn,
          ogrn: settings.ogrn,
          legalAddress: settings.legal_address,
          logo: settings.logo_path,
          colorPrimary: settings.color_primary,
          colorText: settings.color_text,
          colorBg: settings.color_bg,
          paymentsLive: Boolean(settings.yookassa_shop_id),
        }
      : null,
    blocks: blocks.map((block) => ({
      id: block.id,
      type: block.type,
      position: block.position,
      visible: block.is_visible,
      props: asRecord(block.props),
    })),
    categories: categories.map((category) => ({
      id: category.id,
      parentId: category.parent_id,
      name: category.name,
      slug: category.slug,
      description: category.description,
      position: category.position,
      visible: category.is_visible,
    })),
    menu: menuTree,
    menuFlat: menu.map((row) => ({
      id: row.id,
      code: row.menu_code,
      parentId: row.parent_id,
      label: row.label,
      pageId: row.page_id,
      url: row.url,
      href: hrefOf(row),
      position: row.position,
      visible: row.is_visible,
    })),
    delivery: delivery.map((method) => ({
      id: method.id,
      name: method.name,
      eta: method.eta,
      price: method.price,
      active: method.is_active,
      position: method.position,
    })),
    products,
  };
}

export const getPage = createServerFn({ method: "GET" })
  .validator((slug: string) => slug.trim())
  .handler(async ({ data: slug }) => {
    await ensurePageColumns();
    const sql = await getSql();
    const rows = await sql<{ id: string; slug: string; title: string; body: string; status: string; filePath: string; fileName: string }>`
      select id, slug, title, body, status, file_path as "filePath", file_name as "fileName" from pages where slug = ${slug}
    `;
    const page = rows[0];
    if (!page || page.status !== "published") return null;
    return page;
  });

export const emailForLogin = createServerFn({ method: "POST" })
  .validator((raw: string) => raw.trim().slice(0, 120))
  .handler(async ({ data }) => {
    const parsed = parseLoginId(data);
    if (!parsed) return { email: "" };
    if (parsed.kind === "email") return { email: parsed.email };
    const sql = await getSql();
    const rows = await sql<{ email: string }>`
      select u.email
      from profiles p
      join "user" u on u.id = p.user_id
      where p.phone = ${parsed.phone}
      limit 1
    `;
    return { email: rows[0]?.email || parsed.email };
  });

export const getMe = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => actor(context.userId));

export const savePhone = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((phone: string) => {
    const error = phoneError(phone);
    if (error) throw new Error(error);
    return formatRuPhone(normalizeRuPhone(phone) as string);
  })
  .handler(async ({ context, data: phone }) => {
    await actor(context.userId);
    const sql = await getSql();
    await sql`update profiles set phone = ${phone} where user_id = ${context.userId}`;
    return { ok: true as const, phone };
  });

type CheckoutItem = { productId: string; qty: number };

function parseCheckout(input: unknown) {
  if (!input || typeof input !== "object") throw new Error("Некорректный заказ");
  const raw = input as Record<string, unknown>;
  const name = String(raw.name ?? "").trim();
  const phoneRaw = String(raw.phone ?? "");
  const phoneProblem = phoneError(phoneRaw);
  if (phoneProblem) throw new Error(phoneProblem);
  const phone = formatRuPhone(normalizeRuPhone(phoneRaw) as string);
  const address = String(raw.address ?? "").trim();
  const comment = String(raw.comment ?? "").trim().slice(0, 1000);
  const deliveryId = String(raw.deliveryId ?? "").trim();
  const consent = raw.consent === true;
  const items = Array.isArray(raw.items) ? raw.items : [];
  if (name.length < 2) throw new Error("Укажите имя");
  if (!consent) throw new Error("Нужно согласие на обработку данных");
  if (!deliveryId) throw new Error("Выберите доставку");
  const parsed: CheckoutItem[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const productId = String(row.productId ?? "");
    const qty = Math.floor(Number(row.qty));
    if (!productId || qty < 1 || qty > 20) continue;
    parsed.push({ productId, qty });
  }
  if (!parsed.length) throw new Error("Корзина пуста");
  return { name, phone, address, comment, deliveryId, items: parsed };
}

export const placeOrder = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(parseCheckout)
  .handler(async ({ context, data }) => {
    const profile = await actor(context.userId);
    const sql = await getSql();
    const deliveryRows = await sql<{ id: string; name: string; price: number; is_active: boolean }>`
      select id, name, price, is_active from delivery_methods where id = ${data.deliveryId}
    `;
    const delivery = deliveryRows[0];
    if (!delivery || !delivery.is_active) throw new Error("Доставка недоступна");
    const ids = data.items.map((item) => item.productId);
    const products = await sql<{
      id: string;
      name: string;
      sku: string;
      price: number;
      stock: number;
      made_to_order: boolean;
      status: string;
    }>`select id, name, sku, price, stock, made_to_order, status from products where status = 'active'`;
    const lines = data.items.map((item) => {
      const product = products.find((row) => row.id === item.productId && row.status === "active");
      if (!product) throw new Error("В корзине есть товар, которого уже нет");
      if (!product.made_to_order && item.qty > product.stock) {
        throw new Error(`«${product.name}» закончился`);
      }
      return {
        product,
        qty: item.qty,
        line: product.price * item.qty,
      };
    });
    void ids;
    const itemsTotal = lines.reduce((sum, line) => sum + line.line, 0);
    const total = itemsTotal + delivery.price;
    const orderId = nid("ord");
    const seq = await sql<{ n: number }>`select nextval('order_number_seq')::int as n`;
    const number = `SIYA-${seq[0]?.n ?? 10001}`;
    await sql`
      insert into orders (
        id, number, user_id, status, customer_name, customer_phone, customer_email,
        delivery_name, delivery_price, address, comment, items_total, total
      ) values (
        ${orderId}, ${number}, ${context.userId}, 'new', ${data.name}, ${data.phone}, ${profile.email},
        ${delivery.name}, ${delivery.price}, ${data.address}, ${data.comment}, ${itemsTotal}, ${total}
      )
    `;
    for (const line of lines) {
      await sql`
        insert into order_items (id, order_id, product_id, name, sku, unit_price, qty, line_total)
        values (
          ${nid("oi")}, ${orderId}, ${line.product.id}, ${line.product.name}, ${line.product.sku},
          ${line.product.price}, ${line.qty}, ${line.line}
        )
      `;
      if (!line.product.made_to_order) {
        await sql`update products set stock = stock - ${line.qty} where id = ${line.product.id}`;
      }
    }
    await sql`
      insert into order_status_events (id, order_id, from_status, to_status, actor_id)
      values (${nid("ev")}, ${orderId}, null, 'new', ${context.userId})
    `;
    await sql`
      insert into payments (id, order_id, provider, external_id, status, amount, idempotence_key)
      values (${nid("pay")}, ${orderId}, 'yookassa', ${`local-${orderId}`}, 'pending', ${total}, ${orderId})
    `;
    await sql`
      insert into conversations (id, order_id) values (${nid("chat")}, ${orderId})
    `;
    await sql`
      insert into user_consents (id, user_id, document_key) values (${nid("cons")}, ${context.userId}, 'personal_data')
    `;
    await sql`update profiles set name = ${data.name}, phone = ${data.phone} where user_id = ${context.userId}`;
    invalidateStorefront();
    return { orderId, number };
  });

async function orderAccess(userId: string, orderId: string) {
  const profile = await actor(userId);
  const sql = await getSql();
  const rows = await sql<{ id: string; user_id: string }>`
    select id, user_id from orders where id = ${orderId}
  `;
  const order = rows[0];
  if (!order) throw new Error("Заказ не найден");
  const isStaff = profile.role === "owner" || profile.role === "manager";
  if (!isStaff && order.user_id !== userId) throw new Error("Недостаточно прав");
  return { profile, isStaff, order };
}

export const getOrder = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((orderId: string) => orderId)
  .handler(async ({ context, data: orderId }) => {
    await orderAccess(context.userId, orderId);
    const sql = await getSql();
    const orders = await sql<{
      id: string;
      number: string;
      user_id: string;
      status: string;
      customer_name: string;
      customer_phone: string;
      customer_email: string;
      delivery_name: string;
      delivery_price: number;
      address: string;
      comment: string;
      items_total: number;
      total: number;
      created_at: string;
    }>`
      select id, number, user_id, status, customer_name, customer_phone, customer_email,
             delivery_name, delivery_price, address, comment, items_total, total, created_at
      from orders where id = ${orderId}
    `;
    const items = await sql<{
      id: string;
      name: string;
      sku: string;
      unit_price: number;
      qty: number;
      line_total: number;
    }>`
      select id, name, sku, unit_price, qty, line_total from order_items where order_id = ${orderId}
    `;
    const payments = await sql<{ status: string; amount: number }>`
      select status, amount from payments where order_id = ${orderId} order by created_at desc
    `;
    await syncOrderPayments(orderId).catch(() => {});
    const fresh = await sql<{ status: string }>`select status from orders where id = ${orderId}`;
    const events = await sql<{ id: string; to_status: string; created_at: string }>`
      select id, to_status, created_at from order_status_events where order_id = ${orderId} order by created_at
    `;
    const keys = await payKeys();
    const order = orders[0];
    return {
      order: order ? { ...order, status: fresh[0]?.status ?? order.status } : order,
      items,
      events,
      payment: payments[0] ?? null,
      livePayments: keys.yookassa,
      yandexPay: keys.yandex,
    };
  });

export const myOrders = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await actor(context.userId);
    const sql = await getSql();
    return sql<{ id: string; number: string; status: string; total: number; created_at: string }>`
      select id, number, status, total, created_at
      from orders where user_id = ${context.userId}
      order by created_at desc
    `;
  });

function receiptPhone(raw: string) {
  let digits = raw.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("8")) digits = `7${digits.slice(1)}`;
  if (digits.length === 10) digits = `7${digits}`;
  return /^7\d{10}$/.test(digits) ? digits : "";
}

function yooMessage(description?: string) {
  if (/receipt/i.test(description ?? "")) return "ЮKassa не приняла чек. Попробуйте оплатить ещё раз.";
  return "ЮKassa не приняла платёж. Проверьте ключи или напишите в чат заказа.";
}

export const startPayment = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((orderId: string) => orderId)
  .handler(async ({ context, data: orderId }) => {
    const { isStaff } = await orderAccess(context.userId, orderId);
    if (isStaff) throw new Error("Оплату подтверждает покупатель");
    const sql = await getSql();
    const orders = await sql<{
      status: string;
      total: number;
      number: string;
      user_id: string;
      customer_phone: string;
      customer_email: string;
      delivery_name: string;
      delivery_price: number;
    }>`
      select status, total, number, user_id, customer_phone, customer_email, delivery_name, delivery_price
      from orders where id = ${orderId}
    `;
    const order = orders[0];
    if (!order) throw new Error("Заказ не найден");
    if (order.user_id !== context.userId) throw new Error("Недостаточно прав");
    if (order.status !== "new") return { mode: "done" as const };
    const keys = await payKeys();
    if (!keys.yookassa) {
      if (keys.yandex) throw new Error("ЮKassa не настроена");
      return { mode: "test" as const };
    }
    if (await otherPaymentStarted(orderId, "yookassa")) {
      throw new Error("Оплата уже начата через Яндекс Пэй. Завершите её или подождите 15 минут.");
    }
    const shopId = keys.shopId;
    const secret = keys.secret;
    const lines = await sql<{ name: string; unit_price: number; qty: number; line_total: number }>`
      select name, unit_price, qty, line_total from order_items where order_id = ${orderId}
    `;
    const items = lines.map((line) => {
      const exact = line.qty > 0 && line.unit_price * line.qty === line.line_total;
      return {
        description: (line.name || "Товар").slice(0, 128),
        quantity: (exact ? line.qty : 1).toFixed(2),
        amount: { value: ((exact ? line.unit_price : line.line_total) / 100).toFixed(2), currency: "RUB" },
        vat_code: 1,
        payment_mode: "full_prepayment",
        payment_subject: "commodity",
      };
    });
    if (order.delivery_price > 0) {
      items.push({
        description: (order.delivery_name || "Доставка").slice(0, 128),
        quantity: "1.00",
        amount: { value: (order.delivery_price / 100).toFixed(2), currency: "RUB" },
        vat_code: 1,
        payment_mode: "full_prepayment",
        payment_subject: "service",
      });
    }
    if (!items.length) {
      items.push({
        description: order.number,
        quantity: "1.00",
        amount: { value: (order.total / 100).toFixed(2), currency: "RUB" },
        vat_code: 1,
        payment_mode: "full_prepayment",
        payment_subject: "commodity",
      });
    }
    const phone = receiptPhone(order.customer_phone);
    const email =
      order.customer_email.includes("@") && !order.customer_email.endsWith("@phone.siya.shop") ? order.customer_email : "";
    if (!phone && !email) throw new Error("Для чека нужен телефон или почта в заказе");
    const request = getRequest();
    const origin = request ? new URL(request.url).origin : "";
    const idempotence = nid("yk");
    const response = await fetch("https://api.yookassa.ru/v3/payments", {
      method: "POST",
      headers: {
        Authorization: `Basic ${btoa(`${shopId}:${secret}`)}`,
        "Idempotence-Key": idempotence,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        amount: { value: (order.total / 100).toFixed(2), currency: "RUB" },
        capture: true,
        confirmation: { type: "redirect", return_url: `${origin}/account/orders/${orderId}` },
        description: order.number,
        receipt: {
          customer: { ...(email ? { email } : {}), ...(phone ? { phone } : {}) },
          items,
        },
      }),
    });
    const payload = (await response.json()) as {
      id?: string;
      confirmation?: { confirmation_url?: string };
      description?: string;
    };
    if (!response.ok || !payload.confirmation?.confirmation_url || !payload.id) {
      throw new Error(yooMessage(payload.description));
    }
    await sql`
      update payments
      set external_id = ${payload.id}, idempotence_key = ${idempotence}, status = 'pending'
      where order_id = ${orderId} and provider = 'yookassa'
    `;
    return { mode: "redirect" as const, url: payload.confirmation.confirmation_url };
  });

export const startYandexPayment = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((orderId: string) => orderId)
  .handler(async ({ context, data: orderId }) => {
    const { isStaff } = await orderAccess(context.userId, orderId);
    if (isStaff) throw new Error("Оплату подтверждает покупатель");
    const sql = await getSql();
    const orders = await sql<{
      status: string;
      total: number;
      number: string;
      user_id: string;
      customer_phone: string;
      customer_email: string;
      delivery_name: string;
      delivery_price: number;
    }>`
      select status, total, number, user_id, customer_phone, customer_email, delivery_name, delivery_price
      from orders where id = ${orderId}
    `;
    const order = orders[0];
    if (!order) throw new Error("Заказ не найден");
    if (order.user_id !== context.userId) throw new Error("Недостаточно прав");
    if (order.status !== "new") return { mode: "done" as const };
    if (await otherPaymentStarted(orderId, "yandex-pay")) {
      throw new Error("Оплата уже начата через ЮKassa. Завершите её или подождите 15 минут.");
    }
    const lines = await sql<{ product_id: string | null; name: string; qty: number; line_total: number }>`
      select product_id, name, qty, line_total from order_items where order_id = ${orderId}
    `;
    const request = getRequest();
    const origin = request ? new URL(request.url).origin : "https://siya.su";
    const url = await createYandexPayment({
      orderId,
      number: order.number,
      total: order.total,
      phone: order.customer_phone,
      email: order.customer_email,
      origin,
      lines,
      deliveryName: order.delivery_name,
      deliveryPrice: order.delivery_price,
    });
    return { mode: "redirect" as const, url };
  });

export const confirmTestPayment = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((orderId: string) => orderId)
  .handler(async ({ context, data: orderId }) => {
    await orderAccess(context.userId, orderId);
    const keys = await payKeys();
    if (keys.yookassa || keys.yandex) throw new Error("Боевые ключи уже сохранены — тестовый платёж выключен");
    const sql = await getSql();
    const orders = await sql<{ status: string; user_id: string }>`
      select status, user_id from orders where id = ${orderId}
    `;
    const order = orders[0];
    if (!order || order.user_id !== context.userId) throw new Error("Недостаточно прав");
    if (order.status !== "new") return { ok: true };
    await sql`update payments set status = 'succeeded' where order_id = ${orderId}`;
    await sql`update orders set status = 'paid' where id = ${orderId}`;
    await sql`
      insert into order_status_events (id, order_id, from_status, to_status, actor_id)
      values (${nid("ev")}, ${orderId}, 'new', 'paid', ${context.userId})
    `;
    return { ok: true };
  });

let messageEditReady: Promise<void> | null = null;

function ensureMessageEdit() {
  messageEditReady ??= (async () => {
    const sql = await getSql();
    await sql`alter table messages add column if not exists edited_at timestamptz`;
  })().catch((error) => {
    messageEditReady = null;
    throw error;
  });
  return messageEditReady;
}

function presentChat(
  messages: {
    id: string;
    body: string;
    created_at: string;
    sender_id: string;
    sender_name: string | null;
    sender_role: string | null;
    edited_at: string | null;
  }[],
  userId: string,
  isStaff: boolean,
) {
  return {
    canClear: true,
    messages: messages.map((message) => {
      const mine = message.sender_id === userId;
      return {
        id: message.id,
        body: message.body,
        createdAt: message.created_at,
        mine,
        edited: Boolean(message.edited_at),
        canEdit: mine || isStaff,
        canDelete: mine || isStaff,
        name: message.sender_role === "owner" || message.sender_role === "manager" ? "SIYA" : message.sender_name || "Покупатель",
      };
    }),
  };
}

export const loadChat = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((orderId: string) => orderId)
  .handler(async ({ context, data: orderId }) => {
    await ensureMessageEdit();
    const { isStaff } = await orderAccess(context.userId, orderId);
    const sql = await getSql();
    const conv = await sql<{ id: string }>`select id from conversations where order_id = ${orderId}`;
    const conversationId = conv[0]?.id;
    if (!conversationId) {
      return { canClear: false, messages: [] as ReturnType<typeof presentChat>["messages"] };
    }
    if (isStaff) {
      await sql`update conversations set staff_last_read_at = now() where id = ${conversationId}`;
    } else {
      await sql`update conversations set customer_last_read_at = now() where id = ${conversationId}`;
    }
    const messages = await sql<{
      id: string;
      body: string;
      created_at: string;
      sender_id: string;
      sender_name: string | null;
      sender_role: string | null;
      edited_at: string | null;
    }>`
      select m.id, m.body, m.created_at, m.sender_id, m.edited_at, p.name as sender_name, p.role as sender_role
      from messages m
      left join profiles p on p.user_id = m.sender_id
      where m.conversation_id = ${conversationId}
      order by m.created_at
    `;
    return presentChat(messages, context.userId, isStaff);
  });

export const sendChat = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const raw = input as { orderId?: string; body?: string };
    const orderId = String(raw?.orderId ?? "");
    const body = String(raw?.body ?? "").trim().slice(0, 2000);
    if (!orderId || !body) throw new Error("Пустое сообщение");
    return { orderId, body };
  })
  .handler(async ({ context, data }) => {
    const { isStaff } = await orderAccess(context.userId, data.orderId);
    const sql = await getSql();
    const conv = await sql<{ id: string }>`select id from conversations where order_id = ${data.orderId}`;
    const conversationId = conv[0]?.id;
    if (!conversationId) throw new Error("Чат заказа не найден");
    await sql`
      insert into messages (id, conversation_id, sender_id, body)
      values (${nid("msg")}, ${conversationId}, ${context.userId}, ${data.body})
    `;
    if (isStaff) {
      await sql`
        update conversations
        set last_message_at = now(), staff_last_read_at = now()
        where id = ${conversationId}
      `;
    } else {
      await sql`
        update conversations
        set last_message_at = now(), customer_last_read_at = now()
        where id = ${conversationId}
      `;
    }
    return { ok: true };
  });

export const adminOverview = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await staff(context.userId);
    const sql = await getSql();
    const fresh = await sql<{ n: number }>`select count(*)::int as n from orders where status = 'new'`;
    const low = await sql<{ n: number }>`
      select count(*)::int as n from products where stock = 0 and made_to_order = false and status = 'active'
    `;
    const unread = await sql<{ n: number }>`
      select count(*)::int as n
      from conversations c
      left join orders o on o.id = c.order_id
      where exists (
        select 1 from messages m
        where m.conversation_id = c.id
          and m.sender_id = coalesce(o.user_id, c.user_id)
          and m.created_at > coalesce(c.staff_last_read_at, '1970-01-01'::timestamptz)
      )
    `;
    return {
      fresh: Number(fresh[0]?.n ?? 0),
      low: Number(low[0]?.n ?? 0),
      unread: Number(unread[0]?.n ?? 0),
    };
  });

export const adminOrders = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await staff(context.userId);
    const sql = await getSql();
    return sql<{
      id: string;
      number: string;
      status: string;
      customer_name: string;
      total: number;
      created_at: string;
    }>`
      select id, number, status, customer_name, total, created_at
      from orders order by created_at desc
    `;
  });

export const setOrderStatus = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const raw = input as { orderId?: string; status?: string };
    const status = String(raw?.status ?? "");
    if (!ORDER_STATUSES.includes(status as (typeof ORDER_STATUSES)[number])) throw new Error("Неизвестный статус");
    return { orderId: String(raw?.orderId ?? ""), status };
  })
  .handler(async ({ context, data }) => {
    await staff(context.userId);
    const sql = await getSql();
    const rows = await sql<{ status: string }>`select status from orders where id = ${data.orderId}`;
    const current = rows[0]?.status;
    if (!current) throw new Error("Заказ не найден");
    if (current === data.status) return { ok: true };
    await sql`update orders set status = ${data.status} where id = ${data.orderId}`;
    await sql`
      insert into order_status_events (id, order_id, from_status, to_status, actor_id)
      values (${nid("ev")}, ${data.orderId}, ${current}, ${data.status}, ${context.userId})
    `;
    return { ok: true };
  });

export const adminChats = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await staff(context.userId);
    const sql = await getSql();
    const rows = await sql<{
      ref: string;
      number: string;
      customer_name: string;
      last_message_at: string | null;
      last_body: string | null;
      unread: boolean;
    }>`
      select
        case when c.order_id is null then 'shop:' || c.user_id else c.order_id end as ref,
        case when c.order_id is null then 'Без заказа' else o.number end as number,
        coalesce(nullif(o.customer_name, ''), nullif(p.name, ''), nullif(p.phone, ''), 'Покупатель') as customer_name,
        c.last_message_at,
        (select body from messages m where m.conversation_id = c.id order by m.created_at desc limit 1) as last_body,
        exists (
          select 1 from messages m
          where m.conversation_id = c.id
            and m.sender_id = coalesce(o.user_id, c.user_id)
            and m.created_at > coalesce(c.staff_last_read_at, '1970-01-01'::timestamptz)
        ) as unread
      from conversations c
      left join orders o on o.id = c.order_id
      left join profiles p on p.user_id = coalesce(c.user_id, o.user_id)
      where c.order_id is not null or exists (select 1 from messages m where m.conversation_id = c.id)
      order by c.last_message_at desc nulls last
    `;
    return rows;
  });

let shopColumnsReady: Promise<void> | null = null;

function ensureShopColumns() {
  shopColumnsReady ??= (async () => {
    const sql = await getSql();
    await sql`alter table conversations alter column order_id drop not null`;
    await sql`alter table conversations add column if not exists user_id text`;
    await sql`create unique index if not exists conversations_one_shop on conversations (user_id) where order_id is null`;
  })().catch((error) => {
    shopColumnsReady = null;
    throw error;
  });
  return shopColumnsReady;
}

async function shopThread(actorId: string, requested: string) {
  await ensureShopColumns();
  const sql = await getSql();
  let roleRows = await sql<{ role: Role }>`select role from profiles where user_id = ${actorId}`;
  if (!roleRows[0]) {
    const profile = await actor(actorId);
    roleRows = [{ role: profile.role }];
  }
  const isStaff = roleRows[0].role === "owner" || roleRows[0].role === "manager";
  const target = isStaff && requested.trim() ? requested.trim() : actorId;
  if (!isStaff && requested && requested !== actorId) throw new Error("Недостаточно прав");
  const rows = await sql<{ id: string }>`
    select id from conversations where user_id = ${target} and order_id is null
  `;
  return { sql, isStaff, target, conversationId: rows[0]?.id ?? "" };
}

async function ensureShopThread(actorId: string, requested: string) {
  const thread = await shopThread(actorId, requested);
  if (thread.conversationId) return thread;
  const id = nid("chat");
  try {
    await thread.sql`
      insert into conversations (id, user_id) values (${id}, ${thread.target})
    `;
    return { ...thread, conversationId: id };
  } catch {
    const again = await shopThread(actorId, requested);
    if (!again.conversationId) throw new Error("Чат не открылся");
    return again;
  }
}

async function chatMessages(conversationId: string, userId: string, isStaff: boolean) {
  await ensureMessageEdit();
  const sql = await getSql();
  if (isStaff) {
    await sql`update conversations set staff_last_read_at = now() where id = ${conversationId}`;
  } else {
    await sql`update conversations set customer_last_read_at = now() where id = ${conversationId}`;
  }
  const messages = await sql<{
    id: string;
    body: string;
    created_at: string;
    sender_id: string;
    sender_name: string | null;
    sender_role: string | null;
    edited_at: string | null;
  }>`
    select m.id, m.body, m.created_at, m.sender_id, m.edited_at, p.name as sender_name, p.role as sender_role
    from messages m
    left join profiles p on p.user_id = m.sender_id
    where m.conversation_id = ${conversationId}
    order by m.created_at
  `;
  return presentChat(messages, userId, isStaff);
}

export const loadShopChat = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((userId: string) => String(userId ?? ""))
  .handler(async ({ context, data }) => {
    const thread = await shopThread(context.userId, data);
    if (!thread.conversationId) return { canClear: false, messages: [] as ReturnType<typeof presentChat>["messages"] };
    return chatMessages(thread.conversationId, context.userId, thread.isStaff);
  });

export const sendShopChat = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const raw = input as { userId?: string; body?: string };
    const body = String(raw?.body ?? "").trim().slice(0, 2000);
    if (!body) throw new Error("Пустое сообщение");
    return { userId: String(raw?.userId ?? ""), body };
  })
  .handler(async ({ context, data }) => {
    const thread = await ensureShopThread(context.userId, data.userId);
    await thread.sql`
      insert into messages (id, conversation_id, sender_id, body)
      values (${nid("msg")}, ${thread.conversationId}, ${context.userId}, ${data.body})
    `;
    if (thread.isStaff) {
      await thread.sql`
        update conversations set last_message_at = now(), staff_last_read_at = now() where id = ${thread.conversationId}
      `;
    } else {
      await thread.sql`
        update conversations set last_message_at = now(), customer_last_read_at = now() where id = ${thread.conversationId}
      `;
    }
    return { ok: true };
  });

async function messageAccess(actorId: string, messageId: string) {
  await ensureMessageEdit();
  const sql = await getSql();
  const rows = await sql<{
    id: string;
    sender_id: string;
    conversation_id: string;
    order_id: string | null;
    user_id: string | null;
  }>`
    select m.id, m.sender_id, m.conversation_id, c.order_id, c.user_id
    from messages m
    join conversations c on c.id = m.conversation_id
    where m.id = ${messageId}
  `;
  const message = rows[0];
  if (!message) throw new Error("Сообщение не найдено");
  let isStaff = false;
  if (message.order_id) {
    isStaff = (await orderAccess(actorId, message.order_id)).isStaff;
  } else {
    const thread = await shopThread(actorId, message.user_id ?? "");
    if (thread.target !== (message.user_id ?? "")) throw new Error("Недостаточно прав");
    isStaff = thread.isStaff;
  }
  return { sql, message, isStaff };
}

function assertCanChange(isStaff: boolean, senderId: string, actorId: string) {
  if (!isStaff && senderId !== actorId) throw new Error("Можно менять только свои сообщения");
}

export const editChatMessage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const raw = input as { messageId?: string; body?: string };
    const messageId = String(raw?.messageId ?? "").trim();
    const body = String(raw?.body ?? "").trim().slice(0, 2000);
    if (!messageId || !body) throw new Error("Пустое сообщение");
    return { messageId, body };
  })
  .handler(async ({ context, data }) => {
    const { sql, message, isStaff } = await messageAccess(context.userId, data.messageId);
    assertCanChange(isStaff, message.sender_id, context.userId);
    await sql`update messages set body = ${data.body}, edited_at = now() where id = ${message.id}`;
    return { ok: true };
  });

export const deleteChatMessage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((messageId: string) => {
    const id = String(messageId ?? "").trim();
    if (!id) throw new Error("Сообщение не найдено");
    return id;
  })
  .handler(async ({ context, data: messageId }) => {
    const { sql, message, isStaff } = await messageAccess(context.userId, messageId);
    assertCanChange(isStaff, message.sender_id, context.userId);
    await sql`delete from messages where id = ${message.id}`;
    await sql`
      update conversations
      set last_message_at = (select max(created_at) from messages where conversation_id = ${message.conversation_id})
      where id = ${message.conversation_id}
    `;
    return { ok: true };
  });

async function clearConversation(conversationId: string, sql: Awaited<ReturnType<typeof getSql>>) {
  await sql`delete from messages where conversation_id = ${conversationId}`;
  await sql`update conversations set last_message_at = null where id = ${conversationId}`;
}

export const clearOrderChat = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((orderId: string) => {
    const id = String(orderId ?? "").trim();
    if (!id) throw new Error("Чат не найден");
    return id;
  })
  .handler(async ({ context, data: orderId }) => {
    await orderAccess(context.userId, orderId);
    const sql = await getSql();
    const conv = await sql<{ id: string }>`select id from conversations where order_id = ${orderId}`;
    if (conv[0]) await clearConversation(conv[0].id, sql);
    return { ok: true };
  });

export const clearShopChat = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((userId: string) => String(userId ?? ""))
  .handler(async ({ context, data }) => {
    const thread = await shopThread(context.userId, data);
    if (thread.conversationId) await clearConversation(thread.conversationId, thread.sql);
    return { ok: true };
  });

export const adminProducts = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await staff(context.userId);
    return catalogBundle(false);
  });

const RU: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y",
  к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f",
  х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
};

function slugify(value: string) {
  const folded = value
    .trim()
    .toLowerCase()
    .split("")
    .map((char) => RU[char] ?? char)
    .join("");
  return folded.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "tovar";
}

async function freeProductKey(sql: Awaited<ReturnType<typeof getSql>>, column: "slug" | "sku", wanted: string, exceptId: string) {
  const base = wanted || "tovar";
  for (let n = 0; n < 50; n += 1) {
    const candidate = n === 0 ? base : `${base}-${n + 1}`;
    const rows =
      column === "slug"
        ? await sql<{ id: string }>`select id from products where slug = ${candidate}`
        : await sql<{ id: string }>`select id from products where sku = ${candidate}`;
    if (!rows[0] || rows[0].id === exceptId) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

function parseProduct(input: unknown) {
  const raw = input as Record<string, unknown>;
  const name = String(raw.name ?? "").trim();
  if (!name) throw new Error("Нужно название");
  const slug = slugify(String(raw.slug ?? "").trim() || name);
  const sku = String(raw.sku ?? "").trim() || slug;
  const priceRub = Math.round(Number(raw.priceRub));
  if (!Number.isFinite(priceRub) || priceRub < 0) throw new Error("Проверьте цену");
  const compareRaw = raw.compareRub;
  const compareRub =
    compareRaw === null || compareRaw === "" || compareRaw === undefined ? null : Math.round(Number(compareRaw));
  const attributes = Array.isArray(raw.attributes)
    ? raw.attributes
        .map((item) => {
          const row = item as { name?: string; value?: string };
          return { name: String(row?.name ?? "").trim(), value: String(row?.value ?? "").trim() };
        })
        .filter((item) => item.name && item.value)
    : [];
  const images = Array.isArray(raw.images)
    ? raw.images.map((item) => String(item).trim()).filter(Boolean).slice(0, 6)
    : [];
  const status = String(raw.status ?? "draft");
  if (!["draft", "active", "hidden"].includes(status)) throw new Error("Неизвестный статус");
  return {
    id: String(raw.id ?? ""),
    categoryId: String(raw.categoryId ?? "") || null,
    name,
    slug,
    sku,
    short: String(raw.short ?? "").trim(),
    description: String(raw.description ?? "").trim(),
    price: priceRub * 100,
    compareAt: compareRub === null || !Number.isFinite(compareRub) ? null : compareRub * 100,
    stock: Math.max(0, Math.round(Number(raw.stock) || 0)),
    madeToOrder: raw.madeToOrder === true,
    status,
    images,
    attributes,
  };
}

export const saveProduct = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(parseProduct)
  .handler(async ({ context, data }) => {
    await staff(context.userId);
    invalidateStorefront();
    const sql = await getSql();
    const id = data.id || nid("prd");
    const slug = await freeProductKey(sql, "slug", data.slug, id);
    const sku = await freeProductKey(sql, "sku", data.sku, id);
    const found = await sql<{ id: string }>`select id from products where id = ${id}`;
    if (found[0]) {
      await sql`
        update products set
          category_id = ${data.categoryId},
          sku = ${sku},
          slug = ${slug},
          name = ${data.name},
          short_description = ${data.short},
          description = ${data.description},
          price = ${data.price},
          compare_at_price = ${data.compareAt},
          stock = ${data.stock},
          made_to_order = ${data.madeToOrder},
          status = ${data.status},
          updated_at = now()
        where id = ${id}
      `;
    } else {
      const pos = await sql<{ n: number }>`select coalesce(max(position), 0)::int + 1 as n from products`;
      await sql`
        insert into products (
          id, category_id, sku, slug, name, short_description, description,
          price, compare_at_price, stock, made_to_order, status, position
        ) values (
          ${id}, ${data.categoryId}, ${sku}, ${slug}, ${data.name}, ${data.short}, ${data.description},
          ${data.price}, ${data.compareAt}, ${data.stock}, ${data.madeToOrder}, ${data.status}, ${Number(pos[0]?.n ?? 1)}
        )
      `;
    }
    await sql`delete from product_images where product_id = ${id}`;
    for (let index = 0; index < data.images.length; index += 1) {
      await sql`
        insert into product_images (id, product_id, path, alt, position)
        values (${nid("img")}, ${id}, ${data.images[index]}, ${data.name}, ${index})
      `;
    }
    await sql`delete from product_attribute_values where product_id = ${id}`;
    for (let index = 0; index < data.attributes.length; index += 1) {
      const attr = data.attributes[index];
      if (!attr) continue;
      const defs = await sql<{ id: string }>`select id from attribute_defs where name = ${attr.name}`;
      let defId = defs[0]?.id;
      if (!defId) {
        defId = nid("attr");
        await sql`insert into attribute_defs (id, name) values (${defId}, ${attr.name})`;
      }
      await sql`
        insert into product_attribute_values (id, product_id, attribute_id, value, position)
        values (${nid("av")}, ${id}, ${defId}, ${attr.value}, ${index})
      `;
    }
    return { id };
  });

export const deleteProduct = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((id: string) => id)
  .handler(async ({ context, data: id }) => {
    await staff(context.userId);
    invalidateStorefront();
    const sql = await getSql();
    await sql`delete from product_attribute_values where product_id = ${id}`;
    await sql`delete from product_images where product_id = ${id}`;
    await sql`delete from products where id = ${id}`;
    return { ok: true };
  });

export const saveCategory = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const raw = input as { id?: string; name?: string; slug?: string };
    const name = String(raw.name ?? "").trim();
    const slug = String(raw.slug ?? "")
      .trim()
      .toLowerCase();
    if (!name || !slug) throw new Error("Нужны название и адрес категории");
    return { id: String(raw.id ?? ""), name, slug };
  })
  .handler(async ({ context, data }) => {
    await staff(context.userId);
    invalidateStorefront();
    const sql = await getSql();
    if (data.id) {
      await sql`update categories set name = ${data.name}, slug = ${data.slug} where id = ${data.id}`;
      return { id: data.id };
    }
    const id = nid("cat");
    const pos = await sql<{ n: number }>`select coalesce(max(position), 0)::int + 1 as n from categories`;
    await sql`
      insert into categories (id, name, slug, position) values (${id}, ${data.name}, ${data.slug}, ${Number(pos[0]?.n ?? 1)})
    `;
    return { id };
  });

let pageColumnsReady: Promise<void> | null = null;

async function freePageSlug(sql: Awaited<ReturnType<typeof getSql>>, wanted: string, exceptId: string) {
  const base = wanted || "razdel";
  for (let n = 0; n < 50; n += 1) {
    const candidate = n === 0 ? base : `${base}-${n + 1}`;
    const rows = await sql<{ id: string }>`select id from pages where slug = ${candidate}`;
    if (!rows[0] || rows[0].id === exceptId) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

function ensurePageColumns() {
  pageColumnsReady ??= (async () => {
    const sql = await getSql();
    await sql`alter table pages add column if not exists file_path text not null default ''`;
    await sql`alter table pages add column if not exists file_name text not null default ''`;
  })().catch((error) => {
    pageColumnsReady = null;
    throw error;
  });
  return pageColumnsReady;
}

export const adminPages = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await staff(context.userId);
    await ensurePageColumns();
    const sql = await getSql();
    return sql<{ id: string; slug: string; title: string; body: string; status: string; filePath: string; fileName: string }>`
      select id, slug, title, body, status, file_path as "filePath", file_name as "fileName" from pages order by title
    `;
  });

export const savePage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const raw = input as { id?: string; slug?: string; title?: string; body?: string; status?: string; filePath?: string; fileName?: string };
    const title = String(raw.title ?? "").trim();
    if (!title) throw new Error("Нужен заголовок");
    const status = raw.status === "draft" ? "draft" : "published";
    const filePath = String(raw.filePath ?? "").trim();
    const fileName = String(raw.fileName ?? "").trim().slice(0, 120);
    if (filePath && !/^\/uploads\/[\w.-]+\.(pdf|docx?)$/i.test(filePath)) throw new Error("Нужен файл PDF, DOC или DOCX");
    return {
      id: String(raw.id ?? ""),
      slug: slugify(String(raw.slug ?? "").trim() || title),
      title,
      body: String(raw.body ?? ""),
      status,
      filePath,
      fileName: filePath ? fileName : "",
    };
  })
  .handler(async ({ context, data }) => {
    const profile = await actor(context.userId);
    if (profile.role !== "owner" && profile.role !== "manager") throw new Error("Недостаточно прав");
    if (!data.id && profile.role !== "owner") throw new Error("Новый раздел создаёт владелец");
    invalidateStorefront();
    await ensurePageColumns();
    const sql = await getSql();
    const slug = await freePageSlug(sql, data.slug, data.id);
    if (data.id) {
      if (profile.role !== "owner") {
        const rows = await sql<{ id: string }>`select id from pages where id = ${data.id}`;
        if (!rows[0]) throw new Error("Раздел не найден");
      }
      await sql`
        update pages set slug = ${slug}, title = ${data.title}, body = ${data.body}, status = ${data.status},
          file_path = ${data.filePath}, file_name = ${data.fileName}, updated_at = now()
        where id = ${data.id}
      `;
      return { id: data.id };
    }
    const id = nid("page");
    await sql`
      insert into pages (id, slug, title, body, status, file_path, file_name)
      values (${id}, ${slug}, ${data.title}, ${data.body}, ${data.status}, ${data.filePath}, ${data.fileName})
    `;
    return { id };
  });

export const deletePage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((id: string) => id)
  .handler(async ({ context, data: id }) => {
    await ownerOnly(context.userId);
    invalidateStorefront();
    const sql = await getSql();
    await sql`delete from menu_items where page_id = ${id}`;
    await sql`delete from pages where id = ${id}`;
    return { ok: true };
  });

function defaultProps(type: BlockType): { [key: string]: import("@/lib/siya/format").Json } {
  if (type === "hero") return { eyebrow: "", title: "Новый экран", text: "", button: "В каталог", href: "/catalog", image: "/products/hero.jpg" };
  if (type === "benefits") return { title: "Преимущества", items: [{ title: "Пункт", text: "Текст" }] };
  if (type === "category_grid") return { title: "Категории", categoryIds: [] };
  if (type === "product_carousel") return { title: "Товары", productIds: [] };
  if (type === "banner") return { title: "Баннер", text: "", href: "/catalog", image: "/products/hero.jpg" };
  if (type === "text_image") return { title: "Заголовок", text: "", image: "/products/aura.jpg", side: "right" };
  if (type === "reviews") return { title: "Отзывы", items: [{ name: "", city: "", text: "" }] };
  if (type === "faq") return { title: "Вопросы", items: [{ q: "Вопрос", a: "Ответ" }] };
  if (type === "cta") return { title: "Заголовок", text: "", button: "Подробнее", href: "/catalog" };
  return { title: "Контакты" };
}

export const saveBlock = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const raw = input as { id?: string; type?: string; props?: unknown; visible?: boolean };
    const type = String(raw.type ?? "");
    if (!BLOCK_TYPES.includes(type as BlockType)) throw new Error("Неизвестный блок");
    return {
      id: String(raw.id ?? ""),
      type: type as BlockType,
      props: asRecord(raw.props),
      visible: raw.visible !== false,
    };
  })
  .handler(async ({ context, data }) => {
    await staff(context.userId);
    invalidateStorefront();
    const sql = await getSql();
    if (!data.id) {
      const pos = await sql<{ n: number }>`select coalesce(max(position), 0)::int + 1 as n from home_blocks`;
      const id = nid("blk");
      const props = Object.keys(data.props).length === 0 ? defaultProps(data.type) : data.props;
      await sql`
        insert into home_blocks (id, type, position, is_visible, props)
        values (${id}, ${data.type}, ${Number(pos[0]?.n ?? 1)}, ${data.visible}, ${JSON.stringify(props)}::jsonb)
      `;
      return { id };
    }
    await sql`
      update home_blocks
      set props = ${JSON.stringify(data.props)}::jsonb, is_visible = ${data.visible}
      where id = ${data.id}
    `;
    return { id: data.id };
  });

export const moveBlock = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const raw = input as { id?: string; dir?: number };
    return { id: String(raw.id ?? ""), dir: Number(raw.dir) < 0 ? -1 : 1 };
  })
  .handler(async ({ context, data }) => {
    await staff(context.userId);
    invalidateStorefront();
    const sql = await getSql();
    const rows = await sql<{ id: string; position: number }>`select id, position from home_blocks order by position`;
    const index = rows.findIndex((row) => row.id === data.id);
    const swap = rows[index + data.dir];
    const current = rows[index];
    if (!current || !swap) return { ok: true };
    await sql`update home_blocks set position = ${swap.position} where id = ${current.id}`;
    await sql`update home_blocks set position = ${current.position} where id = ${swap.id}`;
    return { ok: true };
  });

export const deleteBlock = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((id: string) => id)
  .handler(async ({ context, data: id }) => {
    await staff(context.userId);
    invalidateStorefront();
    const sql = await getSql();
    await sql`delete from home_blocks where id = ${id}`;
    return { ok: true };
  });

export const saveMenuItem = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const raw = input as {
      id?: string;
      code?: string;
      parentId?: string;
      label?: string;
      pageId?: string;
      url?: string;
      visible?: boolean;
    };
    const label = String(raw.label ?? "").trim();
    const code = raw.code === "footer" ? "footer" : "header";
    if (!label) throw new Error("Нужна подпись");
    return {
      id: String(raw.id ?? ""),
      code,
      parentId: String(raw.parentId ?? "") || null,
      label,
      pageId: String(raw.pageId ?? "") || null,
      url: String(raw.url ?? "").trim(),
      visible: raw.visible !== false,
    };
  })
  .handler(async ({ context, data }) => {
    await staff(context.userId);
    invalidateStorefront();
    const sql = await getSql();
    if (data.id) {
      await sql`
        update menu_items
        set menu_code = ${data.code}, parent_id = ${data.parentId}, label = ${data.label},
            page_id = ${data.pageId}, url = ${data.url}, is_visible = ${data.visible}
        where id = ${data.id}
      `;
      return { id: data.id };
    }
    const pos = await sql<{ n: number }>`select coalesce(max(position), 0)::int + 1 as n from menu_items where menu_code = ${data.code}`;
    const id = nid("menu");
    await sql`
      insert into menu_items (id, menu_code, parent_id, label, page_id, url, position, is_visible)
      values (${id}, ${data.code}, ${data.parentId}, ${data.label}, ${data.pageId}, ${data.url}, ${Number(pos[0]?.n ?? 1)}, ${data.visible})
    `;
    return { id };
  });

export const deleteMenuItem = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((id: string) => id)
  .handler(async ({ context, data: id }) => {
    await staff(context.userId);
    invalidateStorefront();
    const sql = await getSql();
    await sql`delete from menu_items where parent_id = ${id}`;
    await sql`delete from menu_items where id = ${id}`;
    return { ok: true };
  });

export const moveMenuItem = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const raw = input as { id?: string; dir?: number };
    return { id: String(raw.id ?? ""), dir: Number(raw.dir) < 0 ? -1 : 1 };
  })
  .handler(async ({ context, data }) => {
    await staff(context.userId);
    invalidateStorefront();
    const sql = await getSql();
    const rows = await sql<{ id: string; menu_code: string; parent_id: string | null; position: number }>`
      select id, menu_code, parent_id, position from menu_items where id = ${data.id}
    `;
    const current = rows[0];
    if (!current) return { ok: true };
    const siblings = await sql<{ id: string; position: number }>`
      select id, position from menu_items
      where menu_code = ${current.menu_code} and parent_id is not distinct from ${current.parent_id}
      order by position
    `;
    const index = siblings.findIndex((row) => row.id === current.id);
    const swap = siblings[index + data.dir];
    if (!swap || index < 0) return { ok: true };
    await sql`update menu_items set position = ${swap.position} where id = ${current.id}`;
    await sql`update menu_items set position = ${current.position} where id = ${swap.id}`;
    return { ok: true };
  });

export const saveDelivery = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const raw = input as { id?: string; name?: string; eta?: string; priceRub?: number; active?: boolean };
    const name = String(raw.name ?? "").trim();
    if (!name) throw new Error("Нужно название");
    return {
      id: String(raw.id ?? ""),
      name,
      eta: String(raw.eta ?? "").trim(),
      price: Math.max(0, Math.round(Number(raw.priceRub) || 0)) * 100,
      active: raw.active !== false,
    };
  })
  .handler(async ({ context, data }) => {
    await staff(context.userId);
    invalidateStorefront();
    const sql = await getSql();
    if (data.id) {
      await sql`
        update delivery_methods set name = ${data.name}, eta = ${data.eta}, price = ${data.price}, is_active = ${data.active}
        where id = ${data.id}
      `;
      return { id: data.id };
    }
    const id = nid("dlv");
    await sql`
      insert into delivery_methods (id, name, eta, price, is_active, position)
      values (${id}, ${data.name}, ${data.eta}, ${data.price}, ${data.active}, 9)
    `;
    return { id };
  });

export const deleteDelivery = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((id: string) => {
    const value = String(id ?? "").trim();
    if (!value) throw new Error("Не выбран способ");
    return value;
  })
  .handler(async ({ context, data: id }) => {
    await staff(context.userId);
    invalidateStorefront();
    const sql = await getSql();
    await sql`delete from delivery_methods where id = ${id}`;
    return { ok: true };
  });

export const adminSettings = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const profile = await staff(context.userId);
    await ensureSmtpColumns();
    await ensurePayColumns();
    const sql = await getSql();
    const rows = await sql<{
      name: string;
      email: string;
      phone: string;
      legal_name: string;
      inn: string;
      ogrn: string;
      legal_address: string;
      logo_path: string;
      color_primary: string;
      color_text: string;
      color_bg: string;
      yookassa_shop_id: string;
      secret_set: boolean;
      yandex_set: boolean;
      yandex_pay_sandbox: boolean;
      smtp_host: string;
      smtp_port: number;
      smtp_user: string;
      smtp_set: boolean;
    }>`
      select name, email, phone, legal_name, inn, ogrn, legal_address, logo_path,
             color_primary, color_text, color_bg, yookassa_shop_id,
             (yookassa_secret <> '') as secret_set,
             (yandex_pay_key <> '') as yandex_set, yandex_pay_sandbox,
             smtp_host, smtp_port, smtp_user, (smtp_pass <> '') as smtp_set
      from shop_settings where id = 1
    `;
    const row = rows[0];
    const invites = profile.role === "owner" ? await sql<{ email: string }>`select email from staff_invites order by email` : [];
    const managers =
      profile.role === "owner"
        ? await sql<{ user_id: string; email: string; name: string }>`
            select user_id, email, name from profiles where role = 'manager' order by email
          `
        : [];
    return {
      role: profile.role,
      shop: row
        ? {
            name: row.name,
            email: row.email,
            phone: row.phone,
            legalName: row.legal_name,
            inn: row.inn,
            ogrn: row.ogrn,
            legalAddress: row.legal_address,
            logo: row.logo_path,
            colorPrimary: row.color_primary,
            colorText: row.color_text,
            colorBg: row.color_bg,
            shopId: row.yookassa_shop_id,
            secretSet: Boolean(row.secret_set),
            yandexSet: Boolean(row.yandex_set),
            yandexSandbox: row.yandex_pay_sandbox !== false,
            smtpHost: "smtp.yandex.ru",
            smtpPort: 465,
            smtpUser: row.smtp_user,
            smtpSet: Boolean(row.smtp_set),
          }
        : null,
      invites: invites.map((item) => item.email),
      managers,
    };
  });

function hex(value: unknown, fallback: string) {
  const color = String(value ?? "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(color) ? color : fallback;
}

export const saveShop = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const raw = input as Record<string, unknown>;
    const logo = String(raw.logo ?? "");
    if (logo.startsWith("data:") && logo.length > 1_400_000) throw new Error("Логотип слишком большой");
    return {
      name: String(raw.name ?? "").trim() || "SIYA",
      email: (() => {
        const rawEmail = String(raw.email ?? "");
        const problem = emailError(rawEmail);
        if (problem) throw new Error(problem);
        return normalizeEmail(rawEmail) as string;
      })(),
      phone: (() => {
        const rawPhone = String(raw.phone ?? "").trim();
        const problem = phoneError(rawPhone);
        if (problem) throw new Error(problem);
        return formatRuPhone(normalizeRuPhone(rawPhone) as string);
      })(),
      legalName: String(raw.legalName ?? "").trim(),
      inn: String(raw.inn ?? "").trim(),
      ogrn: String(raw.ogrn ?? "").trim(),
      legalAddress: String(raw.legalAddress ?? "").trim(),
      logo,
      colorPrimary: hex(raw.colorPrimary, "#4A1222"),
      colorText: hex(raw.colorText, "#1C1416"),
      colorBg: hex(raw.colorBg, "#F6F1EA"),
      shopId: String(raw.shopId ?? "").trim(),
      secret: String(raw.secret ?? ""),
      touchSecret: raw.touchSecret === true,
      yandexKey: String(raw.yandexKey ?? "").trim(),
      touchYandex: raw.touchYandex === true,
      yandexSandbox: raw.yandexSandbox === true,
      smtpHost: "smtp.yandex.ru",
      smtpPort: 465,
      smtpUser: (() => {
        const user = String(raw.smtpUser ?? "").trim();
        if (!user) return "";
        const problem = emailError(user);
        if (problem) throw new Error(problem);
        return normalizeEmail(user) as string;
      })(),
      smtpPass: String(raw.smtpPass ?? "").slice(0, 128),
      touchSmtp: raw.touchSmtp === true,
    };
  })
  .handler(async ({ context, data }) => {
    await ownerOnly(context.userId);
    invalidateStorefront();
    await ensureSmtpColumns();
    await ensurePayColumns();
    const sql = await getSql();
    if (data.touchSecret) {
      await sql`
        update shop_settings set
          name = ${data.name}, email = ${data.email}, phone = ${data.phone},
          legal_name = ${data.legalName}, inn = ${data.inn}, ogrn = ${data.ogrn}, legal_address = ${data.legalAddress},
          logo_path = ${data.logo}, color_primary = ${data.colorPrimary}, color_text = ${data.colorText}, color_bg = ${data.colorBg},
          yookassa_shop_id = ${data.shopId}, yookassa_secret = ${data.secret}
        where id = 1
      `;
    } else {
      await sql`
        update shop_settings set
          name = ${data.name}, email = ${data.email}, phone = ${data.phone},
          legal_name = ${data.legalName}, inn = ${data.inn}, ogrn = ${data.ogrn}, legal_address = ${data.legalAddress},
          logo_path = ${data.logo}, color_primary = ${data.colorPrimary}, color_text = ${data.colorText}, color_bg = ${data.colorBg},
          yookassa_shop_id = ${data.shopId}
        where id = 1
      `;
    }
    await sql`update shop_settings set yandex_pay_sandbox = ${data.yandexSandbox} where id = 1`;
    if (data.touchYandex) {
      await sql`update shop_settings set yandex_pay_key = ${data.yandexKey} where id = 1`;
    }
    if (data.touchSmtp) {
      if (!data.smtpPass) throw new Error("Введите пароль приложения");
      const sealed = sealMailPass(data.smtpPass);
      await sql`
        update shop_settings set
          smtp_host = 'smtp.yandex.ru', smtp_port = 465, smtp_user = ${data.smtpUser}, smtp_pass = ${sealed}
        where id = 1
      `;
    } else if (data.smtpUser) {
      await sql`
        update shop_settings set smtp_host = 'smtp.yandex.ru', smtp_port = 465, smtp_user = ${data.smtpUser}
        where id = 1
      `;
    }
    return { ok: true };
  });

export const sendTestMail = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const raw = input as { pass?: string; user?: string };
    return { pass: String(raw?.pass ?? ""), user: String(raw?.user ?? "").trim() };
  })
  .handler(async ({ context, data }) => {
    await ownerOnly(context.userId);
    await ensureSmtpColumns();
    const sql = await getSql();
    if (data.user) {
      const problem = emailError(data.user);
      if (problem) throw new Error(problem);
      await sql`update shop_settings set smtp_host = 'smtp.yandex.ru', smtp_port = 465, smtp_user = ${normalizeEmail(data.user)} where id = 1`;
    }
    if (data.pass) {
      await sql`update shop_settings set smtp_pass = ${sealMailPass(data.pass.slice(0, 128))}, smtp_host = 'smtp.yandex.ru', smtp_port = 465 where id = 1`;
    }
    const rows = await sql<{ email: string; smtp_user: string }>`select email, smtp_user from shop_settings where id = 1`;
    const to = rows[0]?.smtp_user || rows[0]?.email;
    if (!to) throw new Error("Укажите ящик Яндекса");
    reserveTestMail();
    await sendMail(to, "SIYA: почта подключена", "Это пробное письмо. Ссылки для восстановления пароля будут приходить с этого ящика.", "test");
    return { ok: true, to };
  });

export const mailLogs = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await ownerOnly(context.userId);
    await ensureSmtpColumns();
    const sql = await getSql();
    return sql<{ id: string; kind: string; recipient: string; status: string; detail: string; createdAt: string }>`
      select id, kind, recipient, status, detail, created_at as "createdAt"
      from mail_log
      order by created_at desc
      limit 20
    `;
  });

export const mailAlerts = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const profile = await actor(context.userId);
    if (profile.role !== "owner") return { count: 0, detail: "" };
    await ensureSmtpColumns();
    const sql = await getSql();
    const rows = await sql<{ detail: string }>`
      select detail from mail_log
      where status = 'fail' and created_at > now() - interval '1 day'
      order by created_at desc
      limit 20
    `;
    return { count: rows.length, detail: rows[0]?.detail ?? "" };
  });

export const inviteManager = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((email: string) => {
    const problem = emailError(email);
    if (problem) throw new Error(problem);
    return normalizeEmail(email) as string;
  })
  .handler(async ({ context, data: email }) => {
    await ownerOnly(context.userId);
    const sql = await getSql();
    await sql`insert into staff_invites (email) values (${email}) on conflict (email) do nothing`;
    await sql`update profiles set role = 'manager' where email = ${email} and role = 'customer'`;
    return { ok: true };
  });

export const removeManager = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((email: string) => email.trim().toLowerCase())
  .handler(async ({ context, data: email }) => {
    await ownerOnly(context.userId);
    const sql = await getSql();
    await sql`delete from staff_invites where email = ${email}`;
    await sql`update profiles set role = 'customer' where email = ${email} and role = 'manager'`;
    return { ok: true };
  });

function personPart(raw: unknown) {
  return String(raw ?? "").trim().replace(/\s+/g, " ");
}

function personOk(value: string) {
  return /^[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё\-\s]{1,59}$/.test(value);
}

export const saveNames = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const raw = input as { lastName?: string; firstName?: string; middleName?: string };
    const lastName = personPart(raw.lastName);
    const firstName = personPart(raw.firstName);
    const middleName = personPart(raw.middleName);
    if (!personOk(lastName)) throw new Error("Укажите фамилию");
    if (!personOk(firstName)) throw new Error("Укажите имя");
    if (middleName && !personOk(middleName)) throw new Error("Проверьте отчество");
    return { lastName, firstName, middleName };
  })
  .handler(async ({ context, data }) => {
    const name = [data.lastName, data.firstName, data.middleName].filter(Boolean).join(" ");
    const sql = await getSql();
    await sql`
      update profiles
      set last_name = ${data.lastName}, first_name = ${data.firstName}, middle_name = ${data.middleName}, name = ${name}
      where user_id = ${context.userId}
    `;
    await sql`update "user" set name = ${name} where id = ${context.userId}`;
    return { name };
  });

const USER_PAGE = 50;

export const adminUsers = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const raw = input as { q?: string; offset?: number };
    const q = String(raw?.q ?? "").trim().slice(0, 80);
    const offset = Math.max(0, Math.floor(Number(raw?.offset) || 0));
    return { q, offset };
  })
  .handler(async ({ context, data }) => {
    await staff(context.userId);
    const sql = await getSql();
    const like = `%${data.q.replace(/[%_]/g, "")}%`;
    let digits = data.q.replace(/\D/g, "");
    if (digits.length >= 11 && (digits.startsWith("7") || digits.startsWith("8"))) digits = digits.slice(1);
    const rows = await sql<{
      userId: string;
      email: string;
      name: string;
      phone: string;
      role: string;
      lastName: string;
      firstName: string;
      middleName: string;
      registeredAt: string;
    }>`
      select p.user_id as "userId", p.email, p.name, p.phone, p.role,
        p.last_name as "lastName", p.first_name as "firstName", p.middle_name as "middleName",
        u."createdAt" as "registeredAt"
      from profiles p
      join "user" u on u.id = p.user_id
      where ${data.q} = ''
        or p.last_name ilike ${like}
        or p.first_name ilike ${like}
        or p.middle_name ilike ${like}
        or p.name ilike ${like}
        or (${digits} <> '' and regexp_replace(p.phone, '[^0-9]', '', 'g') like ${"%" + digits + "%"})
      order by u."createdAt" desc
      limit ${USER_PAGE + 1} offset ${data.offset}
    `;
    return { users: rows.slice(0, USER_PAGE), hasMore: rows.length > USER_PAGE };
  });

export const deleteAccount = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((userId: string) => {
    const id = String(userId ?? "").trim();
    if (!id) throw new Error("Не выбран пользователь");
    return id;
  })
  .handler(async ({ context, data: userId }) => {
    await ownerOnly(context.userId);
    await ensureShopColumns();
    if (userId === context.userId) throw new Error("Нельзя удалить свой аккаунт");
    const sql = await getSql();
    const rows = await sql<{ role: string; email: string }>`
      select role, email from profiles where user_id = ${userId}
    `;
    const profile = rows[0];
    if (!profile) throw new Error("Пользователь не найден");
    if (profile.role === "owner") throw new Error("Аккаунт владельца не удаляется");
    const chats = await sql<{ id: string }>`
      select id from conversations where user_id = ${userId} and order_id is null
    `;
    for (const chat of chats) {
      await sql`delete from messages where conversation_id = ${chat.id}`;
      await sql`delete from conversations where id = ${chat.id}`;
    }
    await sql`delete from user_consents where user_id = ${userId}`;
    if (profile.email) await sql`delete from staff_invites where email = ${profile.email}`;
    await sql`delete from profiles where user_id = ${userId}`;
    await sql`delete from "session" where "userId" = ${userId}`;
    await sql`delete from "account" where "userId" = ${userId}`;
    await sql`delete from "user" where id = ${userId}`;
    return { ok: true };
  });
