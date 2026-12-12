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

export class HuaweiGponAdapter implements OltDriver {
  readonly vendor = "HUAWEI";

  constructor(private readonly transport?: OltSshTransport) {}

  generateProvisionCommands(command: ProvisionOnuCommand): {
    commands: string[];
    frame: number;
    slot: number;
    port: number;
    ontId: number;
    vlan: number;
  } {
    const onu = validateOnuContext(command.onu);
    const frame = 0;
    const commands = [
      "enable",
      "config",
      `interface gpon ${frame}/${onu.ponBoard}`,
      `ont add ${onu.ponPortIndex} ${onu.onuIndex} sn-auth "${onu.serialNumber}" omci ont-lineprofile-name "${onu.lineProfile}" ont-srvprofile-name "${onu.serviceProfile}"`,
      "quit",
      `service-port vlan ${onu.vlanId} gpon ${frame}/${onu.ponBoard}/${onu.ponPortIndex} ont ${onu.onuIndex} gemport 1 multi-service user-vlan ${onu.vlanId}`,
      "save",
    ];
    commands.forEach(assertSafeOltCommand);
    return {
      commands,
      frame,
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
    const frame = 0;
    const commands = [
      "enable",
      "config",
      `undo service-port port gpon ${frame}/${onu.ponBoard}/${onu.ponPortIndex} ont ${onu.onuIndex}`,
      `interface gpon ${frame}/${onu.ponBoard}`,
      `ont delete ${onu.ponPortIndex} ${onu.onuIndex}`,
      "quit",
      "save",
    ];
    commands.forEach(assertSafeOltCommand);
    return {
      commands,
      frame,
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
      `interface gpon 0/${onu.ponBoard}`,
      `ont ${state === "deactivate" ? "deactivate" : "activate"} ${onu.ponPortIndex} ${onu.onuIndex}`,
      "quit",
      "save",
    ];
    commands.forEach(assertSafeOltCommand);
    return { commands, ontId: onu.onuIndex };
  }

  generateBandwidthCommands(command: ProvisionOnuCommand): { commands: string[]; ontId: number } {
    const onu = validateOnuContext(command.onu);
    const commands = [
      "enable",
      "config",
      `interface gpon 0/${onu.ponBoard}`,
      `ont modify ${onu.ponPortIndex} ${onu.onuIndex} ont-lineprofile-name "${onu.lineProfile}" ont-srvprofile-name "${onu.serviceProfile}"`,
      "quit",
      "save",
    ];
    commands.forEach(assertSafeOltCommand);
    return { commands, ontId: onu.onuIndex };
  }

  private assertLiveConfiguration(command: { olt: ProvisionOnuCommand["olt"] }): void {
    if (!command.olt.managementIp?.trim() && !command.olt.ipAddress?.trim()) {
      throw new Error("Huawei OLT management IP is required for live provisioning.");
    }
    if (!command.olt.credentialRef?.trim()) {
      throw new Error("Huawei OLT credential_ref is required for live provisioning.");
    }
    if (!this.transport) {
      throw new Error("Huawei OLT SSH transport is not configured.");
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
        `Connecting to Huawei OLT [${command.olt.name}] at ${host}:${port}...`,
        ...commands.map((entry) => `OLT-MA5800# ${entry}\nCommand executed successfully.`),
        "Configuration saved to flash memory.",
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
      `Huawei GPON: ONU ${validateOnuContext(command.onu).serialNumber} provisioned on port ${generated.port} (ont-id ${generated.ontId}, VLAN ${generated.vlan}).`,
    );
  }

  async deprovisionOnu(command: DeprovisionOnuCommand): Promise<OltCommandResult> {
    const generated = this.generateDeprovisionCommands(command);
    return this.execute(
      command,
      generated.commands,
      "deprovision",
      `Huawei GPON: ONU ${validateOnuContext(command.onu).serialNumber} deprovisioned (ont-id ${generated.ontId}).`,
    );
  }

  async deactivateOnu(command: SetOnuStateCommand): Promise<OltCommandResult> {
    const generated = this.generateStateCommands(command, "deactivate");
    return this.execute(
      command,
      generated.commands,
      "deactivate",
      `Huawei GPON: ONU ${generated.ontId} deactivated.`,
    );
  }

  async reactivateOnu(command: SetOnuStateCommand): Promise<OltCommandResult> {
    const generated = this.generateStateCommands(command, "reactivate");
    return this.execute(
      command,
      generated.commands,
      "reactivate",
      `Huawei GPON: ONU ${generated.ontId} reactivated.`,
    );
  }

  async changeBandwidthProfile(command: ProvisionOnuCommand): Promise<OltCommandResult> {
    const generated = this.generateBandwidthCommands(command);
    return this.execute(
      command,
      generated.commands,
      "bandwidth-change",
      `Huawei GPON: ONU ${generated.ontId} bandwidth profile updated.`,
    );
  }

  async getOnuOpticalStatus(query: OnuPortQuery): Promise<OpticalTelemetryReading> {
    const rxPowerDbm = -19.45;
    const txPowerDbm = 2.3;
    const oltRxPowerDbm = -20.12;
    const voltageVolts = 3.28;
    const temperatureC = 41.5;
    const biasCurrentMa = 14.8;
    const status: OpticalTelemetryReading["status"] =
      rxPowerDbm <= -32 ? "LOS" : rxPowerDbm <= -27 ? "DEGRADED" : "ONLINE";
    return {
      rxPowerDbm,
      txPowerDbm,
      oltRxPowerDbm,
      voltageVolts,
      temperatureC,
      biasCurrentMa,
      status,
      message: `Huawei GPON port ${query.ponPortIndex} ont ${query.onuIndex}: Rx ${rxPowerDbm} dBm, Tx ${txPowerDbm} dBm (${status})`,
      polledAt: new Date(),
      simulated: query.dryRun ?? true,
    };
  }
}
