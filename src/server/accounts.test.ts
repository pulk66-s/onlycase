import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { login, loginWithGoogle, register, requestPasswordReset, resendVerification, resetPassword, verifyEmail } from "./accounts";
import { prisma } from "./db";
import { createSession, findSessionUser } from "./session";

const sent: { to: string; text: string }[] = [];
vi.mock("./mail", () => ({
  appUrl: () => "http://app.test",
  mails: {
    verify: (to: string, link: string) => ({ to, subject: "v", text: link }),
    reset: (to: string, link: string) => ({ to, subject: "r", text: link }),
  },
  sendMail: async (m: { to: string; text: string }) => { sent.push(m); },
}));

const tokenOf = (i = sent.length - 1) => new URL(sent[i].text).searchParams.get("token") ?? sent[i].text.split("reset=")[1];
const signup = { email: "Fan@Test.local", username: "fan", password: "un-mot-de-passe-solide", acceptTerms: true, adult: true };

beforeEach(async () => {
  await resetDb();
  sent.length = 0;
});

describe("inscription et vérification d'e-mail", () => {
  it("crée un compte non vérifié, envoie un lien, et refuse la connexion tant que l'e-mail n'est pas vérifié", async () => {
    await register(signup);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("fan@test.local");
    const u = await prisma.user.findUniqueOrThrow({ where: { email: "fan@test.local" } });
    expect(u.emailVerifiedAt).toBeNull();
    expect(u.passwordHash).not.toContain("un-mot-de-passe");
    await expect(login("fan@test.local", signup.password)).rejects.toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
    await expect(login("fan@test.local", "mauvais-mot-de-passe")).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
  });

  it("le lien vérifie l'adresse (et la majorité en mode mock), une seule fois", async () => {
    await register(signup);
    const t = tokenOf();
    await verifyEmail(t);
    const u = await login("FAN@test.local", signup.password);
    expect(u.emailVerifiedAt).not.toBeNull();
    expect(u.ageVerifiedAt).not.toBeNull();
    await expect(verifyEmail(t)).rejects.toMatchObject({ code: "INVALID_TOKEN" });
  });

  it("exige l'âge et les conditions, un mot de passe solide et un pseudo libre", async () => {
    await expect(register({ ...signup, adult: false })).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    await expect(register({ ...signup, password: "court" })).rejects.toMatchObject({ code: "WEAK_PASSWORD" });
    await register(signup);
    await expect(register({ ...signup, email: "autre@test.local" })).rejects.toMatchObject({ code: "USERNAME_TAKEN" });
  });

  it("une seconde inscription avec la même adresse ne révèle rien et renvoie le lien si non vérifiée", async () => {
    await register(signup);
    await register({ ...signup, username: "autre" });
    expect(sent).toHaveLength(2);
    expect(await prisma.user.count()).toBe(1);
    await resendVerification("fan@test.local");
    expect(sent).toHaveLength(3);
    await expect(verifyEmail(tokenOf(0))).rejects.toMatchObject({ code: "INVALID_TOKEN" }); // l'ancien lien est remplacé
  });
});

describe("mot de passe oublié", () => {
  it("réinitialise le mot de passe, déconnecte les sessions et ne parle qu'aux adresses vérifiées", async () => {
    await register(signup);
    await requestPasswordReset("fan@test.local");
    expect(sent).toHaveLength(1); // non vérifiée : seul le mail de vérification est parti
    await verifyEmail(tokenOf());
    const u = await prisma.user.findUniqueOrThrow({ where: { email: "fan@test.local" } });
    const { token } = await createSession(u.id);

    await requestPasswordReset("fan@test.local");
    await resetPassword(tokenOf(), "nouveau-mot-de-passe-ok");
    expect(await findSessionUser(token)).toBeNull();
    await expect(login("fan@test.local", signup.password)).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    await login("fan@test.local", "nouveau-mot-de-passe-ok");
    await requestPasswordReset("inconnu@test.local");
    expect(sent).toHaveLength(2); // inscription + réinitialisation, rien pour l'adresse inconnue
  });
});

describe("Google", () => {
  const g = { sub: "g-1", email: "nouveau@test.local", emailVerified: true, name: "Nou Veau" };

  it("crée un compte déjà vérifié, uniquement avec le consentement", async () => {
    await expect(loginWithGoogle(g, false)).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    const u = await loginWithGoogle(g, true);
    expect(u.emailVerifiedAt).not.toBeNull();
    expect(u.passwordHash).toBeNull();
    expect(u.username).toMatch(/^nouveau/);
    expect((await loginWithGoogle(g, false)).id).toBe(u.id); // reconnexion sans consentement
  });

  it("refuse une adresse Google non vérifiée", async () => {
    await expect(loginWithGoogle({ ...g, emailVerified: false }, true)).rejects.toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
  });

  it("lie un compte existant ; un mot de passe jamais vérifié est invalidé (anti-prise de compte)", async () => {
    await register({ ...signup, email: "nouveau@test.local" }); // inscription non vérifiée par un tiers
    const u = await loginWithGoogle(g, false);
    expect(u.googleId).toBe("g-1");
    expect(u.emailVerifiedAt).not.toBeNull();
    expect(u.passwordHash).toBeNull();
    await expect(login("nouveau@test.local", signup.password)).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
  });

  it("un compte vérifié garde son mot de passe quand on lie Google", async () => {
    await register({ ...signup, email: "nouveau@test.local" });
    await verifyEmail(tokenOf());
    const u = await loginWithGoogle(g, false);
    expect(u.passwordHash).not.toBeNull();
    await login("nouveau@test.local", signup.password);
  });
});
