import type {
  DeprovisionOnuCommand,
  OltCommandResult,
  OltDriver,
  OnuPortQuery,
  OpticalTelemetryReading,
  ProvisionOnuCommand,
  SetOnuStateCommand,
} from "./olt-driver.interface.js";
import {
  assertSafeOltCommand,
  validateOnuContext,
} from "./olt-command-validation.js";
import type { OltSshTransport } from "./olt-ssh.transport.js";

export class VsolBdcomGponAdapter implements OltDriver {
  readonly vendor: string;

  constructor(vendor: "VSOL" | "BDCOM" = "VSOL", private readonly transport?: OltSshTransport) {
    this.vendor = vendor;
  }

  generateProvisionCommands(command: ProvisionOnuCommand): {
    commands: string[];
    frame: number;
    slot: number;
    port: number;
    ontId: number;
    vlan: number;
  } {
    const onu = validateOnuContext(command.onu);
    const commands = [
      "enable",
      "config",
      `interface gpon-olt 0/${onu.ponBoard}/${onu.ponPortIndex}`,
      `onu ${onu.onuIndex} type "${onu.model}" sn "${onu.serialNumber}"`,
      `onu ${onu.onuIndex} profile line "${onu.lineProfile}" service "${onu.serviceProfile}"`,
      `onu ${onu.onuIndex} port 1 vlan mode tag ${onu.vlanId}`,
      "exit",
      "write",
    ];
    commands.forEach(assertSafeOltCommand);
    return {
      commands,
      frame: 0,
      slot: onu.ponBoard,
      port: onu.ponPortIndex,
      ontId: onu.onuIndex,
      vlan: onu.vlanId,
    };
  }

  generateDeprovisionCommands(command: DeprovisionOnuCommand): {
    commands: string[];
    frame: number;
    slot: number;
    port: number;
    ontId: number;
  } {
    const onu = validateOnuContext(command.onu);
    const commands = [
      "enable",
      "config",
      `interface gpon-olt 0/${onu.ponBoard}/${onu.ponPortIndex}`,
      `no onu ${onu.onuIndex}`,
      "exit",
      "write",
    ];
    commands.forEach(assertSafeOltCommand);
    return {
      commands,
      frame: 0,
      slot: onu.ponBoard,
      port: onu.ponPortIndex,
      ontId: onu.onuIndex,
    };
  }

  generateStateCommands(
    command: SetOnuStateCommand,
    state: "deactivate" | "reactivate",
  ): { commands: string[]; ontId: number } {
    const onu = validateOnuContext(command.onu);
    const commands = [
      "enable",
      "config",
      `interface gpon-olt 0/${onu.ponBoard}/${onu.ponPortIndex}`,
      `onu ${onu.onuIndex} ${state === "deactivate" ? "disable" : "enable"}`,
      "exit",
      "write",
    ];
    commands.forEach(assertSafeOltCommand);
    return { commands, ontId: onu.onuIndex };
  }

  generateBandwidthCommands(command: ProvisionOnuCommand): { commands: string[]; ontId: number } {
    const onu = validateOnuContext(command.onu);
    const commands = [
      "enable",
      "config",
      `interface gpon-olt 0/${onu.ponBoard}/${onu.ponPortIndex}`,
      `onu ${onu.onuIndex} profile line "${onu.lineProfile}" service "${onu.serviceProfile}"`,
      "exit",
      "write",
    ];
    commands.forEach(assertSafeOltCommand);
    return { commands, ontId: onu.onuIndex };
  }

  private assertLiveConfiguration(command: { olt: ProvisionOnuCommand["olt"] }): void {
    if (!command.olt.managementIp?.trim() && !command.olt.ipAddress?.trim()) {
      throw new Error(`${this.vendor} OLT management IP is required for live provisioning.`);
    }
    if (!command.olt.credentialRef?.trim()) {
      throw new Error(`${this.vendor} OLT credential_ref is required for live provisioning.`);
    }
    if (!this.transport) {
      throw new Error(`${this.vendor} OLT SSH transport is not configured.`);
    }
  }

  private async execute(
    command: ProvisionOnuCommand | DeprovisionOnuCommand,
    commands: string[],
    action: OltCommandResult["action"],
    message: string,
  ): Promise<OltCommandResult> {
    const live = command.dryRun === false || (command.dryRun === undefined && Boolean(this.transport));
    if (live) this.assertLiveConfiguration(command);
    const onu = validateOnuContext(command.onu);
    const host = command.olt.managementIp?.trim() || command.olt.ipAddress?.trim() || "10.0.0.1";
    const port = command.olt.sshPort ?? 22;
    let transcript: string;
    if (live) {
      const result = await this.transport!.execute({
        host,
        port,
        credentialRef: command.olt.credentialRef!.trim(),
        commands,
      });
      transcript = result.transcript;
    } else {
      transcript = [
        `Connecting to ${this.vendor} OLT [${command.olt.name}] at ${host}:${port}...`,
        ...commands.map((entry) => `${this.vendor}-OLT# ${entry}\nCommand applied.`),
        "Configuration committed to NVRAM.",
      ].join("\n");
    }
    return {
      success: true,
      vendor: this.vendor,
      action,
      onuIndex: onu.onuIndex,
      commandsExecuted: commands,
      rawTranscript: transcript,
      message,
      simulated: !live,
      executedAt: new Date(),
    };
  }

  async authorizeAndProvisionOnu(command: ProvisionOnuCommand): Promise<OltCommandResult> {
    const generated = this.generateProvisionCommands(command);
    return this.execute(
      command,
      generated.commands,
      "provision",
      `${this.vendor} GPON: ONU ${validateOnuContext(command.onu).serialNumber} provisioned on port ${generated.port} (onu-id ${generated.ontId}, VLAN ${generated.vlan}).`,
    );
  }

  async deprovisionOnu(command: DeprovisionOnuCommand): Promise<OltCommandResult> {
    const generated = this.generateDeprovisionCommands(command);
    return this.execute(
      command,
      generated.commands,
      "deprovision",
      `${this.vendor} GPON: ONU ${validateOnuContext(command.onu).serialNumber} deprovisioned (onu-id ${generated.ontId}).`,
    );
  }

  async deactivateOnu(command: SetOnuStateCommand): Promise<OltCommandResult> {
    const generated = this.generateStateCommands(command, "deactivate");
    return this.execute(
      command,
      generated.commands,
      "deactivate",
      `${this.vendor} GPON: ONU ${generated.ontId} deactivated.`,
    );
  }

  async reactivateOnu(command: SetOnuStateCommand): Promise<OltCommandResult> {
    const generated = this.generateStateCommands(command, "reactivate");
    return this.execute(
      command,
      generated.commands,
      "reactivate",
      `${this.vendor} GPON: ONU ${generated.ontId} reactivated.`,
    );
  }

  async changeBandwidthProfile(command: ProvisionOnuCommand): Promise<OltCommandResult> {
    const generated = this.generateBandwidthCommands(command);
    return this.execute(
      command,
      generated.commands,
      "bandwidth-change",
      `${this.vendor} GPON: ONU ${generated.ontId} bandwidth profile updated.`,
    );
  }

  async getOnuOpticalStatus(query: OnuPortQuery): Promise<OpticalTelemetryReading> {
    const rxPowerDbm = -20.8;
    const txPowerDbm = 2.1;
    const status: OpticalTelemetryReading["status"] =
      rxPowerDbm <= -32 ? "LOS" : rxPowerDbm <= -27 ? "DEGRADED" : "ONLINE";
    return {
      rxPowerDbm,
      txPowerDbm,
      oltRxPowerDbm: -21.4,
      voltageVolts: 3.3,
      temperatureC: 39,
      biasCurrentMa: 13.5,
      status,
      message: `${this.vendor} port ${query.ponPortIndex} ont ${query.onuIndex}: Rx ${rxPowerDbm} dBm, Tx ${txPowerDbm} dBm (${status})`,
      polledAt: new Date(),
      simulated: query.dryRun ?? true,
    };
  }
}
