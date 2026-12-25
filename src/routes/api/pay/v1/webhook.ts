import { createFileRoute } from "@tanstack/react-router";
import { handleYandexWebhook } from "@/lib/siya/payments.server";

export const Route = createFileRoute("/api/pay/v1/webhook")({
  server: {
    handlers: {
      POST: ({ request }) => handleYandexWebhook(request),
    },
  },
});
