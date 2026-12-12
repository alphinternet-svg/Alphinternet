import type { LeadStatus } from "@prisma/client";

import {
  LeadConversionError,
  LeadRepositoryError,
  type LeadAssignmentInput,
  type LeadInput,
  type LeadListQuery,
  type LeadRepository,
  type LeadUpdateInput,
} from "./lead.types.js";

const allowedTransitions: Record<LeadStatus, readonly LeadStatus[]> = {
  NEW: ["ASSIGNED", "CONTACTED", "LOST"],
  ASSIGNED: ["CONTACTED", "LOST"],
  CONTACTED: ["QUALIFIED", "FOLLOW_UP", "LOST"],
  QUALIFIED: ["NEGOTIATION", "QUOTATION", "FOLLOW_UP", "LOST"],
  NEGOTIATION: ["QUOTATION", "FOLLOW_UP", "WON", "LOST"],
  QUOTATION: ["NEGOTIATION", "FOLLOW_UP", "WON", "LOST"],
  FOLLOW_UP: ["CONTACTED", "QUALIFIED", "NEGOTIATION", "QUOTATION", "WON", "LOST"],
  WON: [],
  LOST: [],
};

export class LeadServiceError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = "LeadServiceError";
  }
}

export class LeadService {
  constructor(private readonly repository: LeadRepository) {}

  list(query: LeadListQuery) {
    return this.repository.list(query);
  }

  async get(identifier: string) {
    const lead = await this.repository.findByIdOrBusinessId(identifier);
    if (!lead) {
      throw new LeadServiceError("lead_not_found", "Lead was not found.", 404);
    }
    return lead;
  }

  async create(input: LeadInput) {
    try {
      return await this.repository.create(input);
    } catch (error) {
      if (error instanceof LeadRepositoryError && error.code === "duplicate_business_id") {
        throw new LeadServiceError(
          "duplicate_business_id",
          "A lead with this business ID already exists.",
          409,
        );
      }
      if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
        throw new LeadServiceError(
          "duplicate_business_id",
          "A lead with this business ID already exists.",
          409,
        );
      }
      throw error;
    }
  }

  async update(identifier: string, input: LeadUpdateInput) {
    const lead = await this.repository.update(identifier, input);
    if (!lead) {
      throw new LeadServiceError("lead_not_found", "Lead was not found.", 404);
    }
    return lead;
  }

  async assign(identifier: string, input: LeadAssignmentInput) {
    try {
      const lead = await this.repository.assign(identifier, input);
      if (!lead) {
        throw new LeadServiceError("lead_not_found", "Lead was not found.", 404);
      }
      return lead;
    } catch (error) {
      if (error instanceof LeadRepositoryError) {
        throw new LeadServiceError(
          error.code,
          "The assigned employee was not found or is inactive.",
          error.statusCode,
        );
      }
      throw error;
    }
  }

  async updateStatus(identifier: string, status: LeadStatus, note?: string) {
    const current = await this.repository.findByIdOrBusinessId(identifier);
    if (!current) {
      throw new LeadServiceError("lead_not_found", "Lead was not found.", 404);
    }
    if (current.status !== status && !allowedTransitions[current.status].includes(status)) {
      throw new LeadServiceError(
        "invalid_status_transition",
        `A lead cannot move from ${current.status} to ${status}.`,
        400,
      );
    }
    const updated = await this.repository.updateStatus(identifier, status, note);
    if (!updated) {
      throw new LeadServiceError("lead_not_found", "Lead was not found.", 404);
    }
    return updated;
  }

  async convert(identifier: string) {
    const lead = await this.repository.findByIdOrBusinessId(identifier);
    if (!lead) {
      throw new LeadServiceError("lead_not_found", "Lead was not found.", 404);
    }
    if (lead.status !== "WON") {
      throw new LeadServiceError(
        "lead_not_won",
        "Only a lead with WON status can be converted to a customer.",
        409,
      );
    }
    try {
      const conversion = await this.repository.convert(identifier);
      if (!conversion) {
        throw new LeadServiceError("lead_not_found", "Lead was not found.", 404);
      }
      return conversion;
    } catch (error) {
      if (error instanceof LeadConversionError) {
        throw new LeadServiceError(error.code, error.message, error.statusCode);
      }
      throw error;
    }
  }
}
