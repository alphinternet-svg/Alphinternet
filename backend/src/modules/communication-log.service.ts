import {
  CommunicationLogRepositoryError,
  type CommunicationLogInput,
  type CommunicationLogListQuery,
  type CommunicationLogRepository,
} from "./communication-log.types.js";

export class CommunicationLogServiceError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = "CommunicationLogServiceError";
  }
}

export class CommunicationLogService {
  constructor(private readonly repository: CommunicationLogRepository) {}

  list(query: CommunicationLogListQuery) {
    return this.repository.list(query);
  }

  async get(identifier: string) {
    const record = await this.repository.findById(identifier);
    if (!record) {
      throw new CommunicationLogServiceError(
        "communication_log_not_found",
        "Communication log was not found.",
        404,
      );
    }
    return record;
  }

  async create(input: CommunicationLogInput) {
    if (!input.customerId && !input.leadId && !input.ticketId) {
      throw new CommunicationLogServiceError(
        "communication_relation_required",
        "A customer, lead, or ticket relationship is required.",
        400,
      );
    }
    if (input.followUpAt && !input.leadId) {
      throw new CommunicationLogServiceError(
        "follow_up_requires_lead",
        "Follow-up dates are supported for lead-linked communications.",
        400,
      );
    }
    if (
      ["CALLBACK_REQUESTED", "FOLLOW_UP_REQUIRED"].includes(input.result ?? "") &&
      !input.followUpAt
    ) {
      throw new CommunicationLogServiceError(
        "follow_up_date_required",
        "A follow-up date is required for this communication result.",
        400,
      );
    }

    try {
      return await this.repository.create(input);
    } catch (error) {
      if (error instanceof CommunicationLogRepositoryError) {
        throw new CommunicationLogServiceError(error.code, error.message, error.statusCode);
      }
      throw error;
    }
  }
}
