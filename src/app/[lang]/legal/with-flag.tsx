import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import type { FlagKey } from "@/lib/flags";
import { isEnabled } from "@/server/flags";
import { kycProviderName } from "@/server/kyc";

/**
 * A passage of the legal texts that only applies once a feature is switched on (e.g. the people depicted and their model
 * releases, flag `modelReleases`): it is published at the moment the flag is turned on, never before, and withdrawn if the
 * flag is turned off again. The flag is read at request time (`connection()`, like `FoilOdds`), inside its own Suspense
 * boundary, so the rest of the legal page stays prerendered.
 */
export function WithFlag({ flag, children }: { flag: FlagKey; children: ReactNode }) {
  return (
    <Suspense fallback={null}>
      <FlagGate flag={flag}>{children}</FlagGate>
    </Suspense>
  );
}

export async function FlagGate({ flag, children }: { flag: FlagKey; children: ReactNode }) {
  await connection();
  return (await isEnabled(flag)) ? <>{children}</> : null;
}

/**
 * The passages naming the creators' identity verification provider (Didit): published only while the verification is on (flag
 * `kycVerification`) AND that provider is the one configured (KYC_VERIFICATION), so the texts never name a provider that is not
 * actually used. Read at request time, like `WithFlag`.
 */
export function WithKycProvider({ provider, children }: { provider: string; children: ReactNode }) {
  return (
    <Suspense fallback={null}>
      <KycProviderGate provider={provider}>{children}</KycProviderGate>
    </Suspense>
  );
}

export async function KycProviderGate({ provider, children }: { provider: string; children: ReactNode }) {
  await connection();
  return kycProviderName() === provider && (await isEnabled("kycVerification")) ? <>{children}</> : null;
}

/** The opposite of `WithFlag`: a passage published only while the flag is off (e.g. « photos cannot be traded » while trading is off). */
export function WithoutFlag({ flag, children }: { flag: FlagKey; children: ReactNode }) {
  return (
    <Suspense fallback={null}>
      <FlagOffGate flag={flag}>{children}</FlagOffGate>
    </Suspense>
  );
}

export async function FlagOffGate({ flag, children }: { flag: FlagKey; children: ReactNode }) {
  await connection();
  return (await isEnabled(flag)) ? null : <>{children}</>;
}
