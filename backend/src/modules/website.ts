import { Router, type Request, type Response } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { prisma } from "../database/prisma.js";
import { asyncHandler } from "../http/async-handler.js";

const router = Router();
const publicRouter = Router();

publicRouter.get("/packages", asyncHandler(async (_request: Request, response: Response) => {
  const data = await prisma.websitePackage.findMany({
    where: { active: true },
    orderBy: [{ popular: "desc" }, { name: "asc" }],
    select: {
      id: true,
      business_id: true,
      name: true,
      tier: true,
      price: true,
      speed: true,
      features: true,
      popular: true,
    },
  });
  response.json({
    data: data.map((record) => ({
      id: record.id,
      businessId: record.business_id,
      name: record.name,
      tier: record.tier,
      price: record.price?.toString() ?? null,
      speed: record.speed,
      features: record.features,
      popular: record.popular,
    })),
    total: data.length,
  });
}));

publicRouter.get("/campaigns", asyncHandler(async (_request: Request, response: Response) => {
  const now = new Date();
  const data = await prisma.websiteCampaign.findMany({
    where: {
      status: "ACTIVE",
      active: true,
      OR: [{ start_date: null }, { start_date: { lte: now } }],
      AND: [{ OR: [{ end_date: null }, { end_date: { gte: now } }] }],
    },
    include: {
      website_package: { select: { id: true, name: true, price: true, tier: true } },
    },
    orderBy: { start_date: "asc" },
  });
  response.json({
    data: data.map((record) => ({
      id: record.id,
      name: record.name,
      target: record.target,
      packageName: record.website_package?.name ?? record.package_name,
      packageId: record.website_package?.id ?? "",
      packageTier: record.website_package?.tier ?? null,
      discount: record.discount?.toString() ?? "",
      offerPrice: record.website_package?.price?.toString() ?? null,
      startDate: record.start_date?.toISOString() ?? "",
      endDate: record.end_date?.toISOString() ?? "",
    })),
    total: data.length,
  });
}));

publicRouter.get("/coverage", asyncHandler(async (_request: Request, response: Response) => {
  const data = await prisma.coverageArea.findMany({
    orderBy: [{ region: "asc" }, { name: "asc" }],
    select: { id: true, name: true, status: true, area_type: true, region: true },
  });
  response.json({
    data: data.map((record) => ({
      id: record.id,
      name: record.name,
      district: record.region ?? "Unspecified region",
      division: record.area_type ?? "Unspecified",
      status: record.status.toLowerCase(),
      x: 0,
      y: 0,
    })),
    total: data.length,
  });
}));

publicRouter.get("/statistics", asyncHandler(async (_request: Request, response: Response) => {
  const [customers, services, packages, coverageAreas] = await Promise.all([
    prisma.customer.count({ where: { deletedAt: null } }),
    prisma.customerService.count({ where: { deletedAt: null, status: "ACTIVE" } }),
    prisma.websitePackage.count({ where: { active: true } }),
    prisma.coverageArea.count({ where: { status: "ACTIVE" } }),
  ]);
  const data = [
    { id: "customers", value: String(customers), label: "Customers" },
    { id: "services", value: String(services), label: "Active services" },
    { id: "packages", value: String(packages), label: "Internet packages" },
    { id: "coverage-areas", value: String(coverageAreas), label: "Coverage areas" },
  ];
  response.json({ data, total: data.length });
}));

publicRouter.get("/testimonials", asyncHandler(async (_request: Request, response: Response) => {
  const data = await prisma.testimonial.findMany({
    where: { status: "PUBLISHED" },
    orderBy: { createdAt: "desc" },
    select: { id: true, customer_name: true, company: true, quote: true },
  });
  response.json({
    data: data.map((record) => ({
      id: record.id,
      name: record.customer_name,
      role: record.company ?? "",
      quote: record.quote,
    })),
    total: data.length,
  });
}));

publicRouter.get("/faqs", asyncHandler(async (_request: Request, response: Response) => {
  const data = await prisma.faq.findMany({
    where: { status: "PUBLISHED" },
    orderBy: { createdAt: "asc" },
    select: { id: true, question: true, answer: true },
  });
  response.json({ data, total: data.length });
}));

publicRouter.get("/banners", asyncHandler(async (_request: Request, response: Response) => {
  const data = await prisma.websiteBanner.findMany({
    where: { status: "PUBLISHED" },
    orderBy: { createdAt: "desc" },
    select: { id: true, title: true, subtitle: true },
  });
  response.json({
    data: data.map((record) => ({
      id: record.id,
      title: record.title,
      message: record.subtitle ?? "",
    })),
    total: data.length,
  });
}));

publicRouter.get("/benefits", asyncHandler(async (_request: Request, response: Response) => {
  const settings = await prisma.websiteSetting.findMany({
    where: { key: { startsWith: "public.benefit." } },
    orderBy: { key: "asc" },
    select: { id: true, key: true, value: true },
  });
  response.json({
    data: settings.flatMap((setting) => {
      if (!setting.value) return [];
      return [{
        id: setting.id,
        title: setting.key.slice("public.benefit.".length),
        description: setting.value,
        icon: "check",
      }];
    }),
    total: settings.filter((setting) => setting.value).length,
  });
}));

publicRouter.get("/services", asyncHandler(async (_request: Request, response: Response) => {
  const settings = await prisma.websiteSetting.findMany({
    where: { key: { startsWith: "public.service." } },
    orderBy: { key: "asc" },
    select: { id: true, key: true, value: true },
  });
  response.json({
    data: settings.flatMap((setting) => {
      if (!setting.value) return [];
      return [{
        id: setting.id,
        title: setting.key.slice("public.service.".length),
        description: setting.value,
        icon: "network",
      }];
    }),
    total: settings.filter((setting) => setting.value).length,
  });
}));

const campaignSchema = z.object({
  name: z.string().min(2),
  status: z.enum(["DRAFT", "SCHEDULED", "ACTIVE", "EXPIRED"]).default("DRAFT"),
  targetSegment: z.enum(["HOME", "SME", "CORPORATE", "ALL"]).default("ALL"),
  startDate: z.coerce.date(),
  endDate: z.coerce.date(),
  packageName: z.string().trim().min(2).optional(),
  packageId: z.string().uuid().optional(),
  discount: z.coerce.number().min(0).optional(),
}).strict();

const offerSchema = z.object({
  packageName: z.string().trim().min(2),
  discountPercent: z.number().int().min(0).max(100),
  status: z.enum(["ACTIVE", "EXPIRED"]).default("ACTIVE"),
  targetSegment: z.enum(["HOME", "SME", "CORPORATE", "ALL"]).default("ALL"),
}).strict();
const campaignUpdateSchema = z.object({
  name: z.string().trim().min(2).optional(),
  status: z.enum(["DRAFT", "SCHEDULED", "ACTIVE", "EXPIRED"]).optional(),
  targetSegment: z.enum(["HOME", "SME", "CORPORATE", "ALL"]).optional(),
  startDate: z.coerce.date().optional(),
  endDate: z.coerce.date().optional(),
  packageName: z.string().trim().min(2).optional(),
  packageId: z.string().uuid().nullable().optional(),
  discount: z.coerce.number().min(0).max(100).nullable().optional(),
}).strict();
const offerUpdateSchema = z.object({
  packageName: z.string().trim().min(2).optional(),
  discountPercent: z.number().int().min(0).max(100).optional(),
  status: z.enum(["ACTIVE", "EXPIRED"]).optional(),
  targetSegment: z.enum(["HOME", "SME", "CORPORATE", "ALL"]).optional(),
}).strict();

router.get("/campaigns", asyncHandler(async (_request: Request, response: Response) => {
  const data = await prisma.websiteCampaign.findMany({
    include: { website_package: { select: { id: true, name: true } } },
    orderBy: [{ start_date: "desc" }, { createdAt: "desc" }],
  });
  response.json({
    data: data.map((record) => ({
      id: record.id,
      name: record.name,
      status: record.status,
      targetSegment: record.target ?? "ALL",
      startDate: record.start_date?.toISOString() ?? "",
      endDate: record.end_date?.toISOString() ?? "",
      packageName: record.website_package?.name ?? record.package_name ?? "",
      packageId: record.website_package?.id ?? "",
      discount: record.discount?.toString() ?? "",
    })),
    total: data.length,
  });
}));

router.post("/campaigns", asyncHandler(async (request: Request, response: Response) => {
  const parsed = campaignSchema.safeParse(request.body);

  if (!parsed.success) {
    response.status(400).json({ error: "invalid_campaign", issues: parsed.error.issues });
    return;
  }
  if (parsed.data.endDate < parsed.data.startDate) {
    response.status(400).json({ error: "invalid_campaign_dates" });
    return;
  }
  const websitePackage = parsed.data.packageId
    ? await prisma.websitePackage.findUnique({
        where: { id: parsed.data.packageId },
        select: { id: true, name: true },
      })
    : null;
  if (parsed.data.packageId && !websitePackage) {
    response.status(404).json({ error: "website_package_not_found" });
    return;
  }
  const record = await prisma.websiteCampaign.create({
    data: {
      business_id: `CMP-${randomUUID()}`,
      name: parsed.data.name,
      status: parsed.data.status,
      target: parsed.data.targetSegment,
      start_date: parsed.data.startDate,
      end_date: parsed.data.endDate,
      package_name: websitePackage?.name ?? parsed.data.packageName ?? null,
      website_package_id: websitePackage?.id ?? null,
      discount: parsed.data.discount,
      active: parsed.data.status === "ACTIVE",
    },
    include: { website_package: { select: { id: true, name: true } } },
  });
  response.status(201).json({
    data: {
      id: record.id,
      name: record.name,
      status: record.status,
      targetSegment: record.target ?? "ALL",
      startDate: record.start_date?.toISOString() ?? "",
      endDate: record.end_date?.toISOString() ?? "",
      packageName: record.website_package?.name ?? record.package_name ?? "",
      packageId: record.website_package?.id ?? "",
      discount: record.discount?.toString() ?? "",
    },
    message: "Campaign created.",
  });
}));

router.patch("/campaigns/:id", asyncHandler(async (request: Request, response: Response) => {
  const id = typeof request.params.id === "string" ? request.params.id : "";
  const parsed = campaignUpdateSchema.safeParse(request.body);
  if (!id || !parsed.success || Object.keys(parsed.data ?? {}).length === 0) {
    response.status(400).json({ error: "invalid_campaign_update", issues: parsed.success ? undefined : parsed.error.issues });
    return;
  }
  const current = await prisma.websiteCampaign.findFirst({
    where: { OR: [{ id }, { business_id: id }] },
    select: { id: true, start_date: true, end_date: true },
  });
  if (!current) {
    response.status(404).json({ error: "campaign_not_found" });
    return;
  }
  const startDate = parsed.data.startDate ?? current.start_date;
  const endDate = parsed.data.endDate ?? current.end_date;
  if (startDate && endDate && endDate < startDate) {
    response.status(400).json({ error: "invalid_campaign_dates" });
    return;
  }
  let websitePackage: { id: string; name: string } | null = null;
  if (parsed.data.packageId) {
    websitePackage = await prisma.websitePackage.findFirst({
      where: { id: parsed.data.packageId, active: true }, select: { id: true, name: true },
    });
    if (!websitePackage) {
      response.status(404).json({ error: "website_package_not_found" });
      return;
    }
  } else if (parsed.data.packageName) {
    websitePackage = await prisma.websitePackage.findFirst({
      where: { name: parsed.data.packageName, active: true }, select: { id: true, name: true },
    });
  }
  const status = parsed.data.status;
  const record = await prisma.websiteCampaign.update({
    where: { id: current.id },
    data: {
      ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
      ...(status !== undefined ? { status, active: status === "ACTIVE" } : {}),
      ...(parsed.data.targetSegment !== undefined ? { target: parsed.data.targetSegment } : {}),
      ...(parsed.data.startDate !== undefined ? { start_date: parsed.data.startDate } : {}),
      ...(parsed.data.endDate !== undefined ? { end_date: parsed.data.endDate } : {}),
      ...(parsed.data.discount !== undefined ? { discount: parsed.data.discount } : {}),
      ...(parsed.data.packageId !== undefined || parsed.data.packageName !== undefined
        ? { website_package_id: websitePackage?.id ?? null, package_name: websitePackage?.name ?? null }
        : {}),
    },
    include: { website_package: { select: { id: true, name: true } } },
  });
  response.json({ data: {
    id: record.id, name: record.name, status: record.status,
    targetSegment: record.target ?? "ALL", startDate: record.start_date?.toISOString() ?? "",
    endDate: record.end_date?.toISOString() ?? "", packageName: record.website_package?.name ?? record.package_name ?? "",
    packageId: record.website_package?.id ?? "", discount: record.discount?.toString() ?? "",
  }, message: "Campaign updated." });
}));

router.get("/offers", asyncHandler(async (_request: Request, response: Response) => {
  const data = await prisma.websiteOffer.findMany({
    include: { website_package: { select: { name: true } } },
    orderBy: [{ start_date: "desc" }, { createdAt: "desc" }],
  });
  response.json({
    data: data.map((record) => ({
      id: record.id,
      packageName: record.website_package?.name ?? record.package_name ?? "",
      discountPercent: Number(record.discount ?? 0),
      status: record.status === "EXPIRED" ? "EXPIRED" : "ACTIVE",
      targetSegment: record.target ?? "ALL",
    })),
    total: data.length,
  });
}));

router.post("/offers", asyncHandler(async (request: Request, response: Response) => {
  const parsed = offerSchema.safeParse(request.body);

  if (!parsed.success) {
    response.status(400).json({ error: "invalid_offer", issues: parsed.error.issues });
    return;
  }
  const websitePackage = await prisma.websitePackage.findFirst({
    where: { name: parsed.data.packageName, active: true },
    select: { id: true, name: true },
  });
  if (!websitePackage) {
    response.status(404).json({ error: "website_package_not_found" });
    return;
  }
  const record = await prisma.websiteOffer.create({
    data: {
      business_id: `OFF-${randomUUID()}`,
      name: `${parsed.data.discountPercent}% off ${websitePackage.name}`,
      target: parsed.data.targetSegment,
      package_name: websitePackage.name,
      website_package_id: websitePackage.id,
      discount: parsed.data.discountPercent,
      status: parsed.data.status === "EXPIRED" ? "EXPIRED" : "ACTIVE",
      active: parsed.data.status === "ACTIVE",
    },
  });
  response.status(201).json({
    data: {
      id: record.id,
      packageName: websitePackage.name,
      discountPercent: Number(record.discount ?? 0),
      status: record.status === "EXPIRED" ? "EXPIRED" : "ACTIVE",
      targetSegment: record.target ?? "ALL",
    },
    message: "Offer created.",
  });
}));

router.patch("/offers/:id", asyncHandler(async (request: Request, response: Response) => {
  const id = typeof request.params.id === "string" ? request.params.id : "";
  const parsed = offerUpdateSchema.safeParse(request.body);
  if (!id || !parsed.success || Object.keys(parsed.data ?? {}).length === 0) {
    response.status(400).json({ error: "invalid_offer_update", issues: parsed.success ? undefined : parsed.error.issues });
    return;
  }
  const current = await prisma.websiteOffer.findFirst({
    where: { OR: [{ id }, { business_id: id }] },
    select: { id: true, package_name: true, website_package_id: true },
  });
  if (!current) {
    response.status(404).json({ error: "offer_not_found" });
    return;
  }
  const packageName = parsed.data.packageName ?? current.package_name;
  const websitePackage = parsed.data.packageName
    ? await prisma.websitePackage.findFirst({ where: { name: parsed.data.packageName, active: true }, select: { id: true, name: true } })
    : null;
  if (parsed.data.packageName && !websitePackage) {
    response.status(404).json({ error: "website_package_not_found" });
    return;
  }
  const status = parsed.data.status;
  const discount = parsed.data.discountPercent;
  const record = await prisma.websiteOffer.update({
    where: { id: current.id },
    data: {
      ...(status !== undefined ? { status, active: status === "ACTIVE" } : {}),
      ...(parsed.data.targetSegment !== undefined ? { target: parsed.data.targetSegment } : {}),
      ...(discount !== undefined ? { discount, name: `${discount}% off ${packageName ?? "package"}` } : {}),
      ...(parsed.data.packageName !== undefined ? { package_name: websitePackage?.name ?? null, website_package_id: websitePackage?.id ?? null } : {}),
    },
    include: { website_package: { select: { name: true } } },
  });
  response.json({ data: {
    id: record.id, packageName: record.website_package?.name ?? record.package_name ?? "",
    discountPercent: Number(record.discount ?? 0), status: record.status === "EXPIRED" ? "EXPIRED" : "ACTIVE",
    targetSegment: record.target ?? "ALL",
  }, message: "Offer updated." });
}));

export { publicRouter as publicWebsiteRouter, router as websiteRouter };
