import {
  formatFaultInjectionPreflight,
  preflightFaultInjectionTarget,
  readFaultInjectionTargetConfig,
} from "./target-preflight";

export default async function globalSetup(): Promise<void> {
  const config = readFaultInjectionTargetConfig();
  const result = await preflightFaultInjectionTarget(config);
  process.env.R3_PREFLIGHT_APPROVED = "true";
  process.stdout.write(
    `${formatFaultInjectionPreflight(result)}\n`,
  );
}
