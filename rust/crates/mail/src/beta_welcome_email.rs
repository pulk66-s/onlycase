//! Welcome email sent to every account created during the closed beta (`src/server/beta-welcome-email.ts`; French only,
//! written by the super admin).

pub const BETA_WELCOME_SUBJECT: &str = "Bienvenue dans la bêta d'OnlyCase 🎉";

pub fn beta_welcome_text(home: &str) -> String {
    format!(
        r##"Salut à toutes et à tous,

Merci d'avoir rejoint la bêta d'OnlyCase ! J'ai validé votre compte, vous devriez donc déjà pouvoir utiliser l'app : {home}
Si quelque chose bloque à la connexion, répondez simplement à ce mail.

Des bots pour animer l'app
Pour que l'app ne soit pas vide au lancement, j'ai mis en place des comptes bots (ils ont un « [Bot] » devant le nom). Leur contenu est là pour que vous puissiez tester toutes les fonctionnalités dès maintenant.

L'app est à vous
Évidemment, vous êtes invités à publier vos photos et à créer toutes les crates que vous voulez. C'est en s'en servant pour de vrai qu'on trouvera ce qui marche et ce qui coince.
Pendant la bêta, les photos publiées doivent être uniquement SFW : pas de nudité ni de contenu explicite.

Parlez-en autour de vous
N'hésitez surtout pas à partager l'app. Pendant la bêta, je peux créer autant de comptes qu'il faut, à une condition : avoir un nom et un prénom identifiables et savoir de la part de qui vient la personne.

Un concours avec un gros prix à gagner
J'aimerais organiser un concours pendant la bêta, avec un gros prix à la clé. Pour le lancer, il me faut plus de monde : plus vous invitez de personnes, plus vite il démarre ! Les règles du concours seront définies plus tard, je vous les communiquerai dès qu'elles seront prêtes.

Vos idées comptent
Je prépare une page de demandes de fonctionnalités : vous pourrez y proposer vos idées, et je les traiterai une par une.

Une newsletter pour suivre les nouveautés
Je vais aussi lancer une newsletter pour vous présenter les nouvelles fonctionnalités au fur et à mesure qu'elles sortent, histoire que tout le monde reste à jour.

Merci encore de faire partie de l'aventure dès le début. Bonne ouverture de crates !

À très vite,
Le créateur d'OnlyCase

--
Vous recevez ce mail parce que votre compte a été accepté dans la bêta privée d'OnlyCase : {home}"##
    )
}

pub fn beta_welcome_html(home: &str) -> String {
    let host = home.strip_prefix("https://").or_else(|| home.strip_prefix("http://")).unwrap_or(home);
    format!(
        r##"<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Bienvenue sur OnlyCase</title>
</head>
<body style="margin:0;padding:0;background:#f3f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1b2631;">
<span style="display:none;max-height:0;overflow:hidden;opacity:0;">Votre compte est activé : l'app est ouverte, à vous de jouer.</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f3f5f9;">
<tr><td align="center" style="padding:32px 16px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e7eaee;">

    <!-- Header -->
    <tr><td style="background:#00aff0;padding:36px 32px 32px;text-align:center;">
      <div style="font-size:28px;font-weight:800;letter-spacing:-0.5px;color:#ffffff;">OnlyCase</div>
      <div style="display:inline-block;margin-top:10px;padding:4px 12px;border-radius:999px;background:#ffb800;color:#1b2631;font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Bêta privée</div>
      <div style="margin-top:18px;font-size:22px;font-weight:700;color:#ffffff;line-height:1.3;">Bienvenue à bord&nbsp;🎉</div>
    </td></tr>

    <!-- Intro -->
    <tr><td style="padding:32px 32px 8px;font-size:16px;line-height:1.6;">
      <p style="margin:0 0 16px;">Salut à toutes et à tous,</p>
      <p style="margin:0 0 16px;">Merci d'avoir rejoint la bêta d'OnlyCase&nbsp;! J'ai validé votre compte, vous devriez donc <strong>déjà pouvoir utiliser l'app</strong>. Si quelque chose bloque à la connexion, répondez simplement à ce mail.</p>
    </td></tr>

    <!-- CTA -->
    <tr><td align="center" style="padding:8px 32px 24px;">
      <a href="{home}" style="display:inline-block;background:#00aff0;color:#ffffff;text-decoration:none;font-weight:700;font-size:16px;padding:14px 32px;border-radius:999px;">Ouvrir OnlyCase</a>
    </td></tr>

    <!-- Sections -->
    <tr><td style="padding:0 32px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">

        <tr><td style="padding:16px 0;border-top:1px solid #e7eaee;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
            <td valign="top" style="width:44px;font-size:24px;">🤖</td>
            <td valign="top" style="font-size:15px;line-height:1.6;">
              <div style="font-weight:700;font-size:16px;margin-bottom:4px;">Des bots pour animer l'app</div>
              Pour que l'app ne soit pas vide au lancement, j'ai mis en place des comptes bots (ils ont un <span style="background:#e5f6fd;color:#0088bb;padding:1px 6px;border-radius:4px;font-weight:600;">[Bot]</span> devant le nom). Leur contenu est là pour que vous puissiez tester toutes les fonctionnalités dès maintenant.
            </td>
          </tr></table>
        </td></tr>

        <tr><td style="padding:16px 0;border-top:1px solid #e7eaee;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
            <td valign="top" style="width:44px;font-size:24px;">📸</td>
            <td valign="top" style="font-size:15px;line-height:1.6;">
              <div style="font-weight:700;font-size:16px;margin-bottom:4px;">L'app est à vous</div>
              Évidemment, vous êtes invités à <strong>publier vos photos</strong> et à <strong>créer toutes les crates que vous voulez</strong>. C'est en s'en servant pour de vrai qu'on trouvera ce qui marche et ce qui coince.<br><br><strong>Pendant la bêta, les photos publiées doivent être uniquement SFW</strong>&nbsp;: pas de nudité ni de contenu explicite.
            </td>
          </tr></table>
        </td></tr>

        <tr><td style="padding:16px 0;border-top:1px solid #e7eaee;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
            <td valign="top" style="width:44px;font-size:24px;">🤝</td>
            <td valign="top" style="font-size:15px;line-height:1.6;">
              <div style="font-weight:700;font-size:16px;margin-bottom:4px;">Parlez-en autour de vous</div>
              N'hésitez surtout pas à partager l'app. Pendant la bêta, je peux créer autant de comptes qu'il faut, à une condition&nbsp;: avoir un <strong>nom et un prénom identifiables</strong> et savoir <strong>de la part de qui</strong> vient la personne.
            </td>
          </tr></table>
        </td></tr>

        <tr><td style="padding:16px 0;border-top:1px solid #e7eaee;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#fff8e5;border:1px solid #ffb800;border-radius:12px;"><tr>
            <td valign="top" style="width:44px;padding:16px 0 16px 16px;font-size:24px;">🏆</td>
            <td valign="top" style="padding:16px 16px 16px 0;font-size:15px;line-height:1.6;">
              <div style="font-weight:700;font-size:16px;margin-bottom:4px;">Un concours avec un gros prix à gagner</div>
              J'aimerais organiser un <strong>concours pendant la bêta</strong>, avec un <strong>gros prix à la clé</strong>. Pour le lancer, il me faut plus de monde&nbsp;: plus vous invitez de personnes, plus vite il démarre&nbsp;! Les règles du concours seront définies plus tard, je vous les communiquerai dès qu'elles seront prêtes.
            </td>
          </tr></table>
        </td></tr>

        <tr><td style="padding:16px 0;border-top:1px solid #e7eaee;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
            <td valign="top" style="width:44px;font-size:24px;">💡</td>
            <td valign="top" style="font-size:15px;line-height:1.6;">
              <div style="font-weight:700;font-size:16px;margin-bottom:4px;">Vos idées comptent</div>
              Je prépare une <strong>page de demandes de fonctionnalités</strong>&nbsp;: vous pourrez y proposer vos idées, et je les traiterai une par une.
            </td>
          </tr></table>
        </td></tr>

        <tr><td style="padding:16px 0;border-top:1px solid #e7eaee;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
            <td valign="top" style="width:44px;font-size:24px;">📬</td>
            <td valign="top" style="font-size:15px;line-height:1.6;">
              <div style="font-weight:700;font-size:16px;margin-bottom:4px;">Une newsletter pour suivre les nouveautés</div>
              Je vais aussi lancer une newsletter pour vous présenter les nouvelles fonctionnalités au fur et à mesure qu'elles sortent, histoire que tout le monde reste à jour.
            </td>
          </tr></table>
        </td></tr>

      </table>
    </td></tr>

    <!-- Sign-off -->
    <tr><td style="padding:24px 32px 32px;font-size:16px;line-height:1.6;border-top:1px solid #e7eaee;">
      <p style="margin:0 0 16px;">Merci encore de faire partie de l'aventure dès le début. Bonne ouverture de crates&nbsp;!</p>
      <p style="margin:0;">À très vite,<br><strong>Le créateur d'OnlyCase</strong></p>
    </td></tr>

    <!-- Footer -->
    <tr><td style="background:#f3f5f9;padding:20px 32px;text-align:center;font-size:12px;line-height:1.5;color:#7b8794;">
      Vous recevez ce mail parce que votre compte a été accepté dans la bêta privée d'OnlyCase.<br>
      <a href="{home}" style="color:#00aff0;text-decoration:none;">{host}</a>
    </td></tr>

  </table>
</td></tr>
</table>
</body>
</html>"##
    )
}
