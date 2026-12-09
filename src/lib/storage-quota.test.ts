import { describe, expect, it } from "vitest";
import { translate } from "@/i18n/translate";
import { FLAGS } from "./flags";
import { dailyFreesAt, formatUtc, MB, QUOTA_MESSAGES, STORAGE_QUOTA_DEFAULTS, storageQuotaLimits, toMb } from "./storage-quota";

/* Mirrored in rust/crates/catalog/src/storage_quota.rs (unit tests). */
describe("storage quota: limits and arithmetic", () => {
  it("is behind the storageQuota flag, off by default", () => {
    expect(FLAGS.storageQuota.default).toBe(false);
  });

  it("defaults to 2048 MB a day, 20480 MB in all, 10 drafts; each overridden by a positive whole number only", () => {
    expect(STORAGE_QUOTA_DEFAULTS).toEqual({ dailyMb: 2048, totalMb: 20480, drafts: 10 });
    expect(storageQuotaLimits({})).toEqual({ dailyBytes: 2048 * MB, totalBytes: 20480 * MB, drafts: 10 });
    expect(storageQuotaLimits({ STORAGE_QUOTA_DAILY_MB: "100", STORAGE_QUOTA_TOTAL_MB: " 500 ", STORAGE_QUOTA_DRAFTS: "3" })).toEqual({ dailyBytes: 100 * MB, totalBytes: 500 * MB, drafts: 3 });
    for (const bad of ["0", "-5", "1.5", "lots", "", "1234567890"]) {
      expect(storageQuotaLimits({ STORAGE_QUOTA_DAILY_MB: bad, STORAGE_QUOTA_TOTAL_MB: bad, STORAGE_QUOTA_DRAFTS: bad })).toEqual(storageQuotaLimits({}));
    }
  });

  it("shows sizes in whole MB rounded up, and times in UTC rounded up to the minute", () => {
    expect([toMb(0), toMb(1), toMb(MB), toMb(MB + 1)]).toEqual([0, 1, 1, 2]);
    expect(formatUtc(new Date("2026-12-04T14:05:00.000Z"))).toBe("2026-12-04 14:05 UTC");
    expect(formatUtc(new Date("2026-12-04T14:05:00.001Z"))).toBe("2026-12-04 14:06 UTC");
  });

  it("finds when a file fits in the rolling 24 hours: when enough of the oldest uploads have left it", () => {
    const at = (h: number) => new Date(Date.UTC(2026, 11, 3, h));
    const uploads = [{ bytes: 600, at: at(1) }, { bytes: 300, at: at(2) }, { bytes: 100, at: at(3) }];
    expect(dailyFreesAt(uploads, 0, 1000)).toBeNull();
    expect(dailyFreesAt(uploads, 1, 1000)).toEqual(new Date(Date.UTC(2026, 11, 4, 1)));
    expect(dailyFreesAt(uploads, 600, 1000)).toEqual(new Date(Date.UTC(2026, 11, 4, 1)));
    expect(dailyFreesAt(uploads, 601, 1000)).toEqual(new Date(Date.UTC(2026, 11, 4, 2)));
    expect(dailyFreesAt(uploads, 950, 1000)).toEqual(new Date(Date.UTC(2026, 11, 4, 3)));
    expect(dailyFreesAt([], 10, 1000)).toBeNull();
  });

  it("says which limit was hit, the use and when it frees up, in English, French and Spanish", () => {
    const daily = { used: 2048, limit: 2048, freesAt: "2026-12-04 14:06 UTC" };
    expect(translate("en", QUOTA_MESSAGES.daily, daily)).toBe("Daily upload limit reached: you have uploaded 2048 MB of your 2048 MB in the last 24 hours. This file will fit from 2026-12-04 14:06 UTC.");
    expect(translate("fr", QUOTA_MESSAGES.daily, daily)).toBe("Limite d'envoi quotidienne atteinte : tu as envoyé 2048 Mo sur tes 2048 Mo des dernières 24 heures. Ce fichier passera à partir du 2026-12-04 14:06 UTC.");
    expect(translate("es", QUOTA_MESSAGES.daily, daily)).toContain("has subido 2048 MB de tus 2048 MB");
    expect(translate("fr", QUOTA_MESSAGES.total, { used: 20480, limit: 20480 })).toBe("Limite de stockage atteinte : tes fichiers occupent 20480 Mo sur tes 20480 Mo. Supprime des photos, des vidéos ou des collections en brouillon pour faire de la place.");
    expect(translate("fr", QUOTA_MESSAGES.drafts, { count: 10, max: 10 })).toBe("Limite de brouillons atteinte : tu as déjà 10 collections en brouillon (maximum 10). Soumets ou supprime un brouillon pour en créer un nouveau.");
    expect(translate("es", QUOTA_MESSAGES.drafts, { count: 10, max: 10 })).toContain("ya tienes 10 colecciones en borrador");
  });
});
