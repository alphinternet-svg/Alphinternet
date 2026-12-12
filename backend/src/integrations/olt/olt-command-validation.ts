import type { OnuDeviceContext } from "./olt-driver.interface.js";

const TOKEN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SERIAL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

export function boundedOltInteger(
  value: number | null | undefined,
  fallback: number,
  label: string,
  minimum = 1,
  maximum = 256,
): number {
  const resolved = value ?? fallback;
  if (!Number.isInteger(resolved) || resolved < minimum || resolved > maximum) {
    throw new Error(`${label} must be an integer between ${minimum} and ${maximum}.`);
  }
  return resolved;
}

export function validatedOltToken(value: string | null | undefined, fallback: string, label: string): string {
  const resolved = (value ?? fallback).trim();
  if (!TOKEN_PATTERN.test(resolved)) {
    throw new Error(`${label} contains unsupported characters.`);
  }
  return resolved;
}

export function validatedOnuSerial(value: string): string {
  const serial = value.trim().toUpperCase();
  if (!SERIAL_PATTERN.test(serial)) {
    throw new Error("ONU serial number contains unsupported characters.");
  }
  return serial;
}

export function validateOnuContext(onu: OnuDeviceContext): {
  serialNumber: string;
  model: string;
  lineProfile: string;
  serviceProfile: string;
  ponBoard: number;
  ponPortIndex: number;
  onuIndex: number;
  vlanId: number;
} {
  if (!onu.serialNumber?.trim()) {
    throw new Error("ONU serial number is required for OLT provisioning.");
  }
  return {
    serialNumber: validatedOnuSerial(onu.serialNumber),
    model: validatedOltToken(onu.model, "AUTO", "ONU model"),
    lineProfile: validatedOltToken(onu.lineProfile, "DEFAULT-LINE", "Line profile"),
    serviceProfile: validatedOltToken(onu.serviceProfile, "DEFAULT-SRV", "Service profile"),
    ponBoard: boundedOltInteger(onu.ponBoard, 1, "PON board", 1, 32),
    ponPortIndex: boundedOltInteger(onu.ponPortIndex, 1, "PON port index", 1, 64),
    onuIndex: boundedOltInteger(onu.onuIndex, 1, "ONU index", 1, 256),
    vlanId: boundedOltInteger(onu.vlanId, 100, "VLAN ID", 1, 4094),
  };
}

export function assertSafeOltCommand(command: string): void {
  if (!command || command.length > 512 || /[^\x20-\x7E]/.test(command)) {
    throw new Error("OLT command contains unsupported characters or exceeds the length limit.");
  }
}
