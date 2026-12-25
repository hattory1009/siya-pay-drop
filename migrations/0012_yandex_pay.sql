alter table shop_settings add column if not exists yandex_pay_key text not null default '';
alter table shop_settings add column if not exists yandex_pay_sandbox boolean not null default true;
