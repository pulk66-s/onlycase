import type { ReactNode } from "react";
import type { Locale } from "@/i18n/config";
import { COMPANY as C } from "@/lib/legal/company";
import { V } from "../legal/content";

/**
 * The /dsa page: single point of contact (DSA art. 11 and 12), how to report illegal content (art. 16), how decisions are
 * taken and explained (art. 17) and contested (art. 20, 21). Same tone as the legal pages (vouvoiement in French).
 * The contact address is COMPANY.abuseEmail (src/lib/legal/company.ts), still a placeholder until it is filled in.
 */
export const DSA_TITLE = "Illegal content: contact point and reports (DSA)";

/** Per language of the legal texts (`legalTextLocale`): a language without validated texts shows the French one. */
export const DSA_CONTENT: Partial<Record<Locale, ReactNode>> & Record<"en" | "fr", ReactNode> = {
  en: (
    <>
      <p>
        {C.brand} is an online platform within the meaning of the EU Digital Services Act (Regulation (EU) 2022/2065, “DSA”).
        This page explains how to reach us and how to report content you believe to be illegal.
      </p>
      <h2>Single point of contact</h2>
      <p>
        Authorities of the Member States, the European Commission, the European Board for Digital Services (art. 11 DSA)
        and users of the service (art. 12 DSA) can contact us directly and quickly, by electronic means, at:{" "}
        <V>{C.abuseEmail}</V>.
      </p>
      <p>Languages accepted: French and English. Users can also send a report with the form below, without creating an account.</p>
      <h2>Report illegal content</h2>
      <p>
        Anyone, with or without an account, can report content: use the form below, or the “Report illegal content (DSA)” link
        shown on every photo, collection, creator page and private message. A complete report states:
      </p>
      <ul>
        <li>the exact location of the content (its address or identifier, filled in for you from the link);</li>
        <li>the reason why you believe it is illegal, with an explanation;</li>
        <li>your name and e-mail address (optional only for child sexual abuse material, which can be reported anonymously);</li>
        <li>a statement that you report in good faith and that the information is accurate and complete.</li>
      </ul>
      <p>
        If you gave an e-mail address, you receive an acknowledgement with a reference number, then our decision.
        Reports made in bad faith or manifestly unfounded reports, when repeated, may lead to the suspension of their processing.
      </p>
      <h2>How we decide</h2>
      <p>
        Every report is reviewed by a moderator; no decision is taken by automated means. The most serious reports (child sexual
        abuse material, intimate images shared without consent, terrorist content) are handled first. Possible decisions are: no
        action, removal of the content, restriction (a collection taken off sale and out of the catalogue) or suspension of the
        account. Content involving a minor is removed without delay and reported to the authorities (PHAROS,
        internet-signalement.gouv.fr).
      </p>
      <h2>Statement of reasons and internal complaint</h2>
      <p>
        When we remove or restrict content, or suspend an account, the person concerned receives by e-mail a statement of
        reasons (art. 17 DSA): what was decided and about which content, the facts, the ground (the law, or the clause of our
        terms relied on), the absence of automated means, and the ways to contest it.
      </p>
      <p>
        The person concerned, and the person who sent the report, can lodge a complaint free of charge within 6 months of the
        decision (art. 20 DSA), through the link in the decision e-mail. A moderator reviews it and replies with a reasoned
        answer; a decision found to be wrong is reversed.
      </p>
      <h2>Other remedies</h2>
      <p>
        You can also turn to a certified out-of-court dispute settlement body (art. 21 DSA; the list is published by the
        European Commission), or bring the matter before the competent courts at any time.
      </p>
      <h2>Retention</h2>
      <p>
        Reports, statements of reasons and complaints are kept for one year after they are handled, as proof of the
        moderation, then deleted. The moderation log is kept for five years.
      </p>
    </>
  ),
  fr: (
    <>
      <p>
        {C.brand} est une plateforme en ligne au sens du règlement européen sur les services numériques (règlement (UE)
        2022/2065, « DSA »). Cette page explique comment nous joindre et comment signaler un contenu que vous estimez illicite.
      </p>
      <h2>Point de contact unique</h2>
      <p>
        Les autorités des États membres, la Commission européenne, le comité européen des services numériques (art. 11 du
        DSA) et les utilisateurs du service (art. 12 du DSA) peuvent nous contacter directement et rapidement, par voie
        électronique, à l’adresse : <V>{C.abuseEmail}</V>.
      </p>
      <p>Langues acceptées : français et anglais. Les utilisateurs peuvent aussi signaler un contenu avec le formulaire ci-dessous, sans créer de compte.</p>
      <h2>Signaler un contenu illicite</h2>
      <p>
        Toute personne, avec ou sans compte, peut signaler un contenu : utilisez le formulaire ci-dessous, ou le lien
        « Signaler un contenu illicite (DSA) » présent sur chaque photo, collection, page de créateur et message privé.
        Un signalement complet indique :
      </p>
      <ul>
        <li>l’emplacement exact du contenu (son adresse ou son identifiant, prérempli depuis le lien) ;</li>
        <li>la raison pour laquelle vous l’estimez illicite, avec une explication ;</li>
        <li>vos nom et adresse e-mail (facultatifs uniquement pour les contenus pédopornographiques, qui peuvent être signalés anonymement) ;</li>
        <li>une déclaration attestant votre bonne foi et l’exactitude des informations fournies.</li>
      </ul>
      <p>
        Si vous avez donné une adresse e-mail, vous recevez un accusé de réception avec un numéro de référence, puis notre
        décision. Les signalements de mauvaise foi ou manifestement infondés, s’ils se répètent, peuvent entraîner la
        suspension de leur traitement.
      </p>
      <h2>Comment nous décidons</h2>
      <p>
        Chaque signalement est examiné par un modérateur ; aucune décision n’est prise par des moyens automatisés. Les
        signalements les plus graves (contenus pédopornographiques, images intimes diffusées sans consentement, contenus
        terroristes) sont traités en priorité. Les décisions possibles sont : aucune mesure, retrait du contenu, restriction
        (collection retirée de la vente et du catalogue) ou suspension du compte. Un contenu impliquant un mineur est retiré
        sans délai et signalé aux autorités (PHAROS, internet-signalement.gouv.fr).
      </p>
      <h2>Exposé des motifs et réclamation interne</h2>
      <p>
        Lorsque nous retirons ou restreignons un contenu, ou suspendons un compte, la personne concernée reçoit par e-mail un
        exposé des motifs (art. 17 du DSA) : la décision et le contenu visé, les faits, le fondement (la loi, ou la clause de
        nos conditions invoquée), l’absence de moyens automatisés, et les voies de recours.
      </p>
      <p>
        La personne concernée, ainsi que l’auteur du signalement, peuvent introduire gratuitement une réclamation dans les
        6 mois suivant la décision (art. 20 du DSA), grâce au lien figurant dans l’e-mail de décision. Un modérateur
        l’examine et y répond de manière motivée ; une décision reconnue infondée est annulée.
      </p>
      <h2>Autres recours</h2>
      <p>
        Vous pouvez également saisir un organisme de règlement extrajudiciaire des litiges certifié (art. 21 du DSA ; la liste
        est publiée par la Commission européenne), ou porter le litige devant les juridictions compétentes à tout moment.
      </p>
      <h2>Conservation</h2>
      <p>
        Les signalements, exposés des motifs et réclamations sont conservés un an après leur traitement, comme preuve de la
        modération, puis supprimés. Le journal de modération est conservé cinq ans.
      </p>
    </>
  ),
};
