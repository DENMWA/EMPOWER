export const NDIS_REGISTRATION_PRICING_START = "2027-01-01";

export type NdisRegistrationCheck = {
  registrationGroup: string;
  status: "registered" | "unregistered";
  effectiveFrom: string;
  effectiveTo: string;
};

export type NdisRegistrationPricing =
  | { kind: "common" }
  | { kind: "differentiated"; unregisteredLimit: number | null };

export function ndisRegistrationGroup(code: string) {
  return /^\d{2}_\d{3}_(\d{4})_\d+_\d+(?:_[A-Z]+)*$/i.exec(code)?.[1] || "";
}

export function resolveNdisRegistrationLimit(
  serviceDate: string,
  code: string,
  registeredLimit: number,
  pricing: NdisRegistrationPricing | undefined,
  checks: readonly NdisRegistrationCheck[]
): number | null {
  if (!Number.isFinite(registeredLimit) || registeredLimit <= 0 || !pricing) return null;
  if (pricing.kind === "common") return registeredLimit;
  const group = ndisRegistrationGroup(code);
  if (!group) return null;
  const matching = checks.filter((check) => check.registrationGroup === group
    && check.effectiveFrom <= serviceDate && check.effectiveTo >= serviceDate);
  if (matching.length !== 1) return null;
  if (matching[0].status === "registered") return registeredLimit;
  if (matching[0].status !== "unregistered") return null;
  const limit = pricing.unregisteredLimit;
  return limit !== null && Number.isFinite(limit) && limit > 0 && limit < registeredLimit ? limit : null;
}

