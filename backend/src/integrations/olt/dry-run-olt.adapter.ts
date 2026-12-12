import { HuaweiGponAdapter } from "./huawei-gpon.adapter.js";
import { VsolBdcomGponAdapter } from "./vsol-bdcom-gpon.adapter.js";
import { ZteGponAdapter } from "./zte-gpon.adapter.js";
import { validateOnuContext } from "./olt-command-validation.js";
import type {
  DeprovisionOnuCommand,
  OltCommandResult,
  OltDriver,
  OnuPortQuery,
  OpticalTelemetryReading,
  ProvisionOnuCommand,
  SetOnuStateCommand,
} from "./olt-driver.interface.js";

export class DryRunOltAdapter implements OltDriver {
  readonly vendor: string;
  private readonly delegate: OltDriver;

  constructor(vendor: string = "GENERIC") {
    const normalized = vendor.trim().toUpperCase();
    this.vendor = normalized || "GENERIC";
    if (["HUAWEI", "MA5608T", "MA5800"].includes(this.vendor)) {
      this.delegate = new HuaweiGponAdapter();
    } else if (this.vendor === "BDCOM") {
      this.delegate = new VsolBdcomGponAdapter("BDCOM");
    } else if (this.vendor === "ZTE") {
      this.delegate = new ZteGponAdapter();
    } else {
      this.delegate = new VsolBdcomGponAdapter("VSOL");
    }
  }

  private validateProvisionCommand(command: ProvisionOnuCommand): void {
    if (!command.olt?.name?.trim()) {
      throw new Error("OLT device configuration with name is required.");
    }
    validateOnuContext(command.onu);
  }

  private validateStateCommand(command: SetOnuStateCommand): void {
    if (!command.olt?.name?.trim()) {
      throw new Error("OLT device configuration is required.");
    }
    validateOnuContext(command.onu);
  }

  private simulated(result: OltCommandResult): OltCommandResult {
    return {
      ...result,
      vendor: this.vendor,
      simulated: true,
      message: `[DRY-RUN] ${result.message}`,
    };
  }

  async authorizeAndProvisionOnu(command: ProvisionOnuCommand): Promise<OltCommandResult> {
    this.validateProvisionCommand(command);
    return this.simulated(await this.delegate.authorizeAndProvisionOnu({ ...command, dryRun: true }));
  }

  async deprovisionOnu(command: DeprovisionOnuCommand): Promise<OltCommandResult> {
    this.validateStateCommand(command);
    return this.simulated(await this.delegate.deprovisionOnu({ ...command, dryRun: true }));
  }

  async deactivateOnu(command: SetOnuStateCommand): Promise<OltCommandResult> {
    this.validateStateCommand(command);
    return this.simulated(await this.delegate.deactivateOnu({ ...command, dryRun: true }));
  }

  async reactivateOnu(command: SetOnuStateCommand): Promise<OltCommandResult> {
    this.validateStateCommand(command);
    return this.simulated(await this.delegate.reactivateOnu({ ...command, dryRun: true }));
  }

  async changeBandwidthProfile(command: ProvisionOnuCommand): Promise<OltCommandResult> {
    this.validateProvisionCommand(command);
    return this.simulated(await this.delegate.changeBandwidthProfile({ ...command, dryRun: true }));
  }

  async getOnuOpticalStatus(query: OnuPortQuery): Promise<OpticalTelemetryReading> {
    const reading = await this.delegate.getOnuOpticalStatus({ ...query, dryRun: true });
    return {
      ...reading,
      simulated: true,
      message: `[DRY-RUN] ${reading.message}`,
    };
  }
}
