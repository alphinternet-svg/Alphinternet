import type {
  OpticalPoller,
  OpticalPollResult,
  OpticalPollTarget,
} from "./optical-poller.types.js";

export class MockOpticalPoller implements OpticalPoller {
  async poll(targets: OpticalPollTarget[]): Promise<OpticalPollResult[]> {
    return targets.map((target) => {
      const pattern = target.onuIndex % 10;
      const dyingGasp = pattern === 2;
      const los = pattern === 0;
      const rxPowerDbm = los ? -35 : dyingGasp ? -24 : pattern === 1 ? -20 : -29;
      return {
        target,
        reachable: true,
        rxPowerDbm,
        txPowerDbm: pattern === 1 ? 3.2 : 2.4,
        oltRxPowerDbm: rxPowerDbm - 8,
        temperatureC: 42,
        voltageV: 3.3,
        los,
        dyingGasp,
        polledAt: new Date(),
      };
    });
  }
}
