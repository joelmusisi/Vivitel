import { cmsv6Call, type Cmsv6CallResult } from "./client";
import { loadPlatformConfig } from "./assetRefresh";
import { cmsv6TopCompanies, parseCmsv6Companies } from "./companyLink";
import { normalizeCmsv6DeviceId, padCmsv6DeviceId } from "./standalone";
import type { Cmsv6CompanyLink } from "./companyTypes";
import type { Cmsv6ServerLogin } from "./storage";
import { flattenCmsv6Vehicles } from "./vehicles";

/** CMSV6 device type for a video device. */
const VIDEO_DEVICE_TYPE = 7;
const REGISTER_TIMEOUT_MS = 12_000;

export type Cmsv6Registration = {
  ok: boolean;
  status: "created" | "already-on-cmsv6" | "failed";
  message: string;
};

type Caller = (action: string, params: Record<string, unknown>) => Promise<Cmsv6CallResult>;

const textOf = (value: unknown) => String(value ?? "").trim();
const failed = (message: string): Cmsv6Registration => ({ ok: false, status: "failed", message });

function chooseCompanyName(data: unknown, link: Cmsv6CompanyLink | undefined): { name: string } | { problem: string } {
  const companies = parseCmsv6Companies(data);
  let name = "";
  if (link) {
    name = textOf(companies.find((row) => row.id === link.companyId)?.name);
    if (!name) return { problem: "The CMSV6 company linked to this site was not found. Link the site to a company first." };
  } else {
    const tops = cmsv6TopCompanies(companies);
    if (tops.length !== 1) return { problem: "Link this site to a CMSV6 company first, under 808 GPS → Device Settings." };
    name = textOf(tops[0].name);
  }
  // CMSV6 matches companies by name when adding a vehicle, so a shared name would be a guess.
  const same = companies.filter((row) => textOf(row.name).toLowerCase() === name.toLowerCase());
  if (!name || same.length !== 1) return { problem: `More than one CMSV6 company is called "${name}". Rename one of them first.` };
  return { name };
}

/**
 * Put a Standalone camera on CMSV6. Nothing already on the account is changed: addVehicle
 * overwrites a plate that exists, so a device or plate already there is never sent to it.
 */
export async function registerCmsv6Vehicle(input: {
  call: Caller;
  asset: Record<string, unknown>;
  companyLink?: Cmsv6CompanyLink;
  language?: string;
}): Promise<Cmsv6Registration> {
  const devIdno = padCmsv6DeviceId(textOf(input.asset.cameraSerial) || textOf(input.asset.imei));
  if (!devIdno) return failed("This camera needs its CMSV6 device ID.");
  const plate = textOf(input.asset.registration) || textOf(input.asset.assetDescription) || devIdno;

  const listed = await input.call("StandardApiAction_queryUserVehicle", { language: input.language || "en" });
  if (!listed.ok) return failed(listed.message || "CMSV6 did not return its vehicle list.");
  const vehicles = flattenCmsv6Vehicles(listed.data);
  const key = normalizeCmsv6DeviceId(devIdno);
  if (vehicles.some((row) => normalizeCmsv6DeviceId(row.devIdno || row.deviceId) === key)) {
    return { ok: true, status: "already-on-cmsv6", message: "This camera is already on CMSV6." };
  }
  if (vehicles.some((row) => textOf(row.vehiIdno).toLowerCase() === plate.toLowerCase())) {
    return failed(`CMSV6 already has a vehicle called "${plate}" with a different camera.`);
  }

  const company = chooseCompanyName(listed.data, input.companyLink);
  if ("problem" in company) return failed(company.problem);

  const added = await input.call("StandardApiAction_addVehicle", {
    vehiIdno: plate,
    devIdno,
    devType: VIDEO_DEVICE_TYPE,
    factoryType: 0,
    companyName: company.name
  });
  if (!added.ok) return failed(added.message || "CMSV6 did not accept this camera.");
  return { ok: true, status: "created", message: `Camera added to CMSV6 as ${plate}.` };
}

/** Saving or commissioning a Standalone camera off ZA. A problem here never undoes the VIVI save. */
export async function registerCmsv6StandaloneAsset(input: {
  kv: { get: (key: string) => Promise<string | null | undefined>; set: (key: string, value: string) => Promise<void> };
  tenantId: string;
  site: string;
  serverLogin?: Cmsv6ServerLogin;
  asset: Record<string, unknown>;
}): Promise<Cmsv6Registration> {
  const work = (async () => {
    const config = await loadPlatformConfig(input.kv, input.tenantId, input.site, undefined, input.serverLogin);
    if (!config) return failed("The CMSV6 connection has not been set up on the server yet.");
    return registerCmsv6Vehicle({
      call: (action, params) => cmsv6Call(config, action, params),
      asset: input.asset,
      companyLink: config.companyLink,
      language: config.language
    });
  })();
  const timeout = new Promise<Cmsv6Registration>((resolve) =>
    setTimeout(() => resolve(failed("CMSV6 took too long to answer. Use Commission asset to try again.")), REGISTER_TIMEOUT_MS)
  );
  return Promise.race([work, timeout]).catch((error: unknown) => failed(textOf((error as Error)?.message) || "CMSV6 could not be reached."));
}
