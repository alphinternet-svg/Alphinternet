import { env } from "../../config/env.js";
import { DryRunOltAdapter } from "./dry-run-olt.adapter.js";
import { HuaweiGponAdapter } from "./huawei-gpon.adapter.js";
import { VsolBdcomGponAdapter } from "./vsol-bdcom-gpon.adapter.js";
import { ZteGponAdapter } from "./zte-gpon.adapter.js";
import { Ssh2OltTransport, type OltSshTransport } from "./olt-ssh.transport.js";
import type { OltDriver } from "./olt-driver.interface.js";

export type OltDriverFactoryOptions = {
  transport?: OltSshTransport;
};

export function getOltDriver(
  vendor?: string | null,
  mode?: string | null,
  options: OltDriverFactoryOptions = {},
): OltDriver {
  const normalizedVendor = (vendor || "GENERIC").trim().toUpperCase();
  const effectiveMode = mode?.trim().toLowerCase();

  if (effectiveMode === "live" && env.HARDWARE_PROVISIONING_MODE === "live") {
    const transport =
      options.transport ??
      new Ssh2OltTransport({
        managementCidrs: env.OLT_SSH_MANAGEMENT_CIDRS,
        credentialsJson: env.OLT_SSH_CREDENTIALS_JSON,
        connectTimeoutMs: env.OLT_SSH_CONNECT_TIMEOUT_MS,
        commandTimeoutMs: env.OLT_SSH_COMMAND_TIMEOUT_MS,
        maxOutputBytes: env.OLT_SSH_MAX_OUTPUT_BYTES,
      });
    if (["HUAWEI", "MA5608T", "MA5800"].includes(normalizedVendor)) {
      return new HuaweiGponAdapter(transport);
    }
    if (normalizedVendor === "BDCOM") {
      return new VsolBdcomGponAdapter("BDCOM", transport);
    }
    if (normalizedVendor === "VSOL") {
      return new VsolBdcomGponAdapter("VSOL", transport);
    }
    if (normalizedVendor === "ZTE") {
      return new ZteGponAdapter(transport);
    }
    throw new Error(`Live SSH provisioning is not supported for OLT vendor ${normalizedVendor}.`);
  }

  return new DryRunOltAdapter(normalizedVendor);
}
