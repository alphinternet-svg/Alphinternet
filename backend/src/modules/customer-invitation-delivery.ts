import { createHash, randomBytes } from "node:crypto";

export type ResendEmailClient = {
  emails: {
    send: (payload: {
      from: string;
      to: string | string[];
      subject: string;
      html?: string;
      text?: string;
      [key: string]: unknown;
    }) => Promise<{
      data?: {
        id?: string | null;
      } | null;
      error?: {
        message?: string | null;
      } | null;
    }>;
  };
};

export class CustomerInvitationDeliveryError extends Error {
  constructor(
    message: string,
    readonly code = "customer_invitation_delivery_failed",
  ) {
    super(message);
    this.name = "CustomerInvitationDeliveryError";
  }
}

export function hashInvitationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createInvitationToken(): string {
  return randomBytes(32).toString("hex");
}

export function buildCustomerInvitationActivationUrl(baseUrl: string, token: string): string {
  const normalizedBaseUrl = baseUrl.trim().replace(/\/+$/, "");
  const url = new URL(normalizedBaseUrl || "http://localhost:5173");
  if (!url.pathname || url.pathname === "/") {
    url.pathname = "/customer-auth/activate";
  }
  const params = new URLSearchParams(url.search);
  params.set("token", token);
  url.search = params.toString();
  return url.toString();
}

export function createCustomerInvitationDelivery({
  client,
  from,
  baseUrl,
}: {
  client?: ResendEmailClient | null;
  from?: string | null;
  baseUrl?: string | null;
}) {
  const configured = Boolean(client && from && baseUrl);

  return {
    isConfigured: () => configured,
    async sendInvitation({
      to,
      customerName,
      activationUrl,
      expiresAt,
    }: {
      to: string;
      customerName: string;
      activationUrl: string;
      expiresAt: Date;
    }): Promise<{ deliveryId: string }> {
      if (!configured || !client || !from || !baseUrl) {
        throw new CustomerInvitationDeliveryError(
          "Customer invitation delivery is unavailable.",
          "customer_invitation_delivery_unavailable",
        );
      }

      const response = await client.emails.send({
        from,
        to: [to],
        subject: "Activate your Alphinternet customer account",
        text: [
          `Hello ${customerName},`,
          "",
          "Activate your Alphinternet customer account using the link below.",
          "",
          `Activation link: ${activationUrl}`,
          "",
          `This invitation expires at ${expiresAt.toISOString()}.`,
        ].join("\n"),
        html: [
          `<p>Hello ${customerName},</p>`,
          "<p>Activate your Alphinternet customer account using the link below.</p>",
          `<p><a href="${activationUrl}">Activate account</a></p>`,
          `<p>This invitation expires at ${expiresAt.toISOString()}.</p>`,
        ].join(""),
      });

      if (response.error?.message) {
        throw new CustomerInvitationDeliveryError(
          response.error.message,
          "customer_invitation_delivery_failed",
        );
      }
      const deliveryId = response.data?.id;
      if (!deliveryId) {
        throw new CustomerInvitationDeliveryError(
          "The email provider returned an ambiguous delivery result.",
          "customer_invitation_delivery_failed",
        );
      }
      return { deliveryId };
    },
  };
}
