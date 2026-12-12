import type {
  DeprovisionOnuCommand,
  ProvisionOnuCommand,
  SetOnuStateCommand,
} from "./olt-driver.interface.js";
import {
  assertSafeOltCommand,
  validateOnuContext,
} from "./olt-command-validation.js";
import type { OltSshTransport } from "./olt-ssh.transport.js";
import { VsolBdcomGponAdapter } from "./vsol-bdcom-gpon.adapter.js";

export class ZteGponAdapter extends VsolBdcomGponAdapter {
  readonly vendor = "ZTE";

  constructor(transport?: OltSshTransport) {
    super("VSOL", transport);
  }

  override generateProvisionCommands(command: ProvisionOnuCommand) {
    const onu = validateOnuContext(command.onu);
    const commands = [
      "enable",
      "config",
      `interface gpon-olt_1/${onu.ponBoard}/${onu.ponPortIndex}`,
      `onu ${onu.onuIndex} type "${onu.model}" sn "${onu.serialNumber}"`,
      `onu ${onu.onuIndex} profile line "${onu.lineProfile}"`,
      `onu ${onu.onuIndex} profile service "${onu.serviceProfile}"`,
      `onu ${onu.onuIndex} port 1 vlan mode tag ${onu.vlanId}`,
      "exit",
      "write",
    ];
    commands.forEach(assertSafeOltCommand);
    return {
      commands,
      frame: 1,
      slot: onu.ponBoard,
      port: onu.ponPortIndex,
      ontId: onu.onuIndex,
      vlan: onu.vlanId,
    };
  }

  override generateDeprovisionCommands(command: DeprovisionOnuCommand) {
    const onu = validateOnuContext(command.onu);
    const commands = [
      "enable",
      "config",
      `interface gpon-olt_1/${onu.ponBoard}/${onu.ponPortIndex}`,
      `no onu ${onu.onuIndex}`,
      "exit",
      "write",
    ];
    commands.forEach(assertSafeOltCommand);
    return {
      commands,
      frame: 1,
      slot: onu.ponBoard,
      port: onu.ponPortIndex,
      ontId: onu.onuIndex,
    };
  }

  override generateStateCommands(command: SetOnuStateCommand, state: "deactivate" | "reactivate") {
    const onu = validateOnuContext(command.onu);
    const commands = [
      "enable",
      "config",
      `interface gpon-olt_1/${onu.ponBoard}/${onu.ponPortIndex}`,
      `onu ${onu.onuIndex} admin-state ${state === "deactivate" ? "down" : "up"}`,
      "exit",
      "write",
    ];
    commands.forEach(assertSafeOltCommand);
    return { commands, ontId: onu.onuIndex };
  }

  override generateBandwidthCommands(command: ProvisionOnuCommand) {
    const onu = validateOnuContext(command.onu);
    const commands = [
      "enable",
      "config",
      `interface gpon-olt_1/${onu.ponBoard}/${onu.ponPortIndex}`,
      `onu ${onu.onuIndex} profile line "${onu.lineProfile}"`,
      `onu ${onu.onuIndex} profile service "${onu.serviceProfile}"`,
      "exit",
      "write",
    ];
    commands.forEach(assertSafeOltCommand);
    return { commands, ontId: onu.onuIndex };
  }
}
