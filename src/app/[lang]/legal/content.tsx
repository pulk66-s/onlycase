import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { COMPANY as C, type LegalSlug } from "@/lib/legal/company";
import { FOIL_CHANCE } from "@/lib/draw/foil";
import { FoilOdds, Odds } from "./odds";
import { WithFlag } from "./with-flag";

/** Value to fill in: highlighted while it is in square brackets. */
export function V({ children }: { children: string }) {
  return children.startsWith("[") ? <mark className="todo">{children}</mark> : <>{children}</>;
}

export const CONTENT: Record<LegalSlug, ReactNode> = {
  "mentions-legales": (
    <>
      <h2>Site publisher</h2>
      <p>
        {C.brand} is published by <V>{C.legalName}</V>, <V>{C.form}</V> with share capital of <V>{C.capital}</V>,
        registered under <V>{C.registration}</V>, VAT <V>{C.vat}</V>.<br />
        Registered office: <V>{C.address}</V>.<br />
        Publication director: <V>{C.publisher}</V>.<br />
        Contact: <V>{C.email}</V>.
      </p>
      <h2>Hosting provider</h2>
      <p><V>{C.host.name}</V>, <V>{C.host.address}</V>, <V>{C.host.phone}</V>.</p>
      <h2>Consumer mediation</h2>
      <p>
        If a dispute with our customer service remains unresolved, you can refer it free of charge to the consumer mediator (médiateur de la consommation):{" "}
        <V>{C.mediator}</V>. You can also use the European online dispute resolution platform:{" "}
        ec.europa.eu/consumers/odr.
      </p>
      <h2>Intellectual property</h2>
      <p>
        The brand, the site, its texts, its interface and its animations are protected. Photographs belong to their
        creators; buying a case gives a private right of access and viewing, not ownership nor the right to
        distribute, copy or resell them.
      </p>
      <h2>Adults-only content</h2>
      <p>This site offers adult content. Access is strictly forbidden to minors.</p>
      <WithFlag flag="dsa">
        <h2>Point of contact (Digital Services Act)</h2>
        <p>
          Single point of contact for the authorities and for users (art. 11 and 12 of Regulation (EU) 2022/2065):{" "}
          <V>{C.abuseEmail}</V>. Languages accepted: French and English. To report illegal content, with or without an account:{" "}
          <Link href="/dsa">onlycase.fr/dsa</Link>.
        </p>
      </WithFlag>
    </>
  ),

  cgu: (
    <>
      <h2>1. Purpose</h2>
      <p>
        These terms govern the use of {C.brand}, a platform where users open “cases” to
        get a randomly drawn photo from a series, collect it and complete the series.
      </p>
      <h2>2. Adults only</h2>
      <p>
        You must be at least 18 (or the age of majority in your country if it is higher). You declare you are an adult at sign-up and an age check is required
        before any purchase; we may suspend or close any account whose adulthood is not established.
      </p>
      <h2>3. Account</h2>
      <p>
        You provide accurate information, keep your credentials confidential and are responsible for the activity of your
        account. An account is strictly personal: resale, lending or sharing are forbidden.
      </p>
      <h2>4. How cases work</h2>
      <ul>
        <li>Each opening draws a photo according to published probabilities for each rarity (see “Responsible play and odds”).</li>
        <li>Duplicates are converted into shards ✦, which you can spend to craft a case from the same collection: a free opening, drawn at random like any other.</li>
        <li>Photos, shards and other items have <b>no monetary value</b>: they cannot be traded, resold or refunded in cash.</li>
        <li>Every draw is verifiable thanks to a cryptographic seed system; you can check it at any time.</li>
      </ul>
      <h2>5. Content and creators</h2>
      <p>
        Creators warrant that they are adults, hold all rights to their content and have obtained the written consent of
        every person depicted, whose adulthood is documented. Illegal or non-consensual content is forbidden and
        removed without delay (see “Report content”).
      </p>
      <h2>6. Prohibited behavior</h2>
      <p>
        Fraud, circumventing limits or age verification, use of bots or exploits, capturing or redistributing
        photos, harassment, any illegal content. We may suspend or close an account in case of breach.
      </p>
      <h2>7. Availability and liability</h2>
      <p>
        We do our best to provide a continuous service, without guaranteeing there will be no interruptions. Our liability
        cannot be incurred for indirect damages, unless the law provides otherwise.
      </p>
      <h2>8. Changes to these terms</h2>
      <p>We may update these terms; significant changes will be notified to you in advance. French law applies, without prejudice to the consumer protection rules of your country of residence.</p>
      <h2>9. Language</h2>
      <p>These terms are written in French; translations are provided for your convenience. If the versions differ, the French version prevails, without prejudice to the mandatory consumer protection rules that apply to you, in particular those of your country of residence.</p>
    </>
  ),

  cgv: (
    <>
      <h2>1. Prices and payment</h2>
      <p>
        Prices are shown in euros, including all taxes. Payment is processed by <V>{C.paymentProvider}</V>; we do not
        store your card details. The purchase is confirmed and the draws are performed once payment is validated.
        An invoice showing the VAT is issued for each paid purchase; it is emailed to you and available in your profile under “My invoices”.
      </p>
      <h2>2. Nature of the service</h2>
      <p>
        A case is digital content supplied immediately, with no physical medium: when opened, a photo is drawn and added
        to your collection.
      </p>
      <h2>3. Right of withdrawal</h2>
      <p>
        In accordance with Article L.221-28, 13° of the French Consumer Code (Code de la consommation), you request immediate performance of the service and
        waive your 14-day right of withdrawal <b>once the content is delivered</b>, since it is supplied right away.
        Before your first purchase you must tick an express box to that effect; we keep the date of that confirmation as proof, and the reminder stays displayed next to every purchase button.
      </p>
      <h2>4. Refunds</h2>
      <p>
        Apart from the right of withdrawal, we refund any case that was not opened or was improperly fulfilled (payment charged without a draw, double
        charge, confirmed technical error). Write to us at <V>{C.email}</V> with the purchase ID.
      </p>
      <h2>5. Spending limit</h2>
      <p>
        You can set a weekly spending limit in your profile, applied over a rolling 7 days. You can lower it at any
        time with immediate effect.
      </p>
      <h2>6. Legal guarantees</h2>
      <p>
        You benefit from the legal guarantee of conformity for digital content (Articles L.224-25-1 et seq. of the French Consumer
        Code).
      </p>
      <h2>7. Customer service and disputes</h2>
      <p>Complaints: <V>{C.email}</V>. Mediation: see the legal notice.</p>
      <h2>8. Language</h2>
      <p>These terms of sale are written in French; translations are provided for your convenience. If the versions differ, the French version prevails, without prejudice to the mandatory consumer protection rules that apply to you, in particular those of your country of residence.</p>
    </>
  ),

  confidentialite: (
    <>
      <p>
        The data controller is <V>{C.legalName}</V> (<V>{C.address}</V>). Data protection contact:{" "}
        <V>{C.dpoEmail}</V>. We handle your account with particular discretion: consuming adult content
        is part of your private life.
      </p>
      <h2>Data we process</h2>
      <table>
        <thead><tr><th>Data</th><th>Why</th><th>Legal basis</th><th>Retention</th></tr></thead>
        <tbody>
          <tr><td>Email, username, password (hashed), Google identifier if you use it</td><td>Create and secure your account, verify your address</td><td>Contract</td><td>Lifetime of the account</td></tr>
          <tr><td>Sign-in sessions and links sent by email (verification, forgotten password)</td><td>Keep you signed in, verify your address, reset your password</td><td>Contract</td><td>Until they expire, then 7 days</td></tr>
          <tr><td>Connection log: date and time, IP address, browser, sign-in method (password, Google, invitation, access token), success or failure and its reason</td><td>Keep connection data as the law requires, secure your account (spot break-in attempts)</td><td>Legal obligation (LCEN, art. 6-II; decree no. 2021-1362), legitimate interest</td><td>1 year, then deleted automatically, including after the account is deleted</td></tr>
          <WithFlag flag="retainDeletedIdentity">
            <tr><td>After the account is closed: email, username, Google identifier, account creation date (and, for a creator, their creator handle and name), encrypted</td><td>Answer a request from a judicial authority</td><td>Legal obligation (LCEN, art. 6-II; decree no. 2021-1362)</td><td>1 year after the account is closed, then deleted automatically</td></tr>
          </WithFlag>
          <tr><td>Age verification (result only)</td><td>Block access for minors</td><td>Legal obligation</td><td>Lifetime of the account</td></tr>
          <tr><td>Creators’ identity verification (result only, the documents stay with the provider)</td><td>Check who publishes photos</td><td>Legal obligation, legitimate interest</td><td>Successful check: lifetime of the account; unsuccessful: 90 days after its last update</td></tr>
          <tr><td>Purchases and amounts, invoices</td><td>Billing, spending limits, disputes</td><td>Contract, legal obligation</td><td>At least 10 years (accounting)</td></tr>
          <tr><td>Draws, collection, shards and the seeds your draws used</td><td>Run the service and prove fairness</td><td>Contract, legitimate interest</td><td>Kept with no time limit (append-only draw log), attached to an anonymised account once yours is deleted; a revealed seed no draw used: 30 days</td></tr>
          <tr><td>Private messages</td><td>Talk with creators</td><td>Contract</td><td>Deleted with your account; otherwise 3 years after the conversation’s last message, unless it is the subject of a report</td></tr>
          <tr><td>Reports (sent by you or about you), with a copy of the reported message</td><td>Moderate the platform, handle illegal content</td><td>Legal obligation, legitimate interest</td><td>Until the decision, then 1 year; 5 years for a message reported as a threat or as endangering a minor</td></tr>
          <WithFlag flag="modelReleases">
            <tr><td>People depicted in collections: name or alias given by the creator, the creator’s attestation that they are adults and consented (date, version of the text), signed model release if the creator uploads it, log of who opened it</td><td>Prove that the people depicted are adults and consented, handle reports, answer the authorities</td><td>Legal obligation, legitimate interest (establishing and defending rights)</td><td>As long as the collection’s photos remain accessible on OnlyCase, including in members’ collections, then 6 years; deleted with a collection draft that was never published</td></tr>
          </WithFlag>
          <tr><td>Log of moderation actions</td><td>Prove moderation decisions if they are disputed</td><td>Legitimate interest</td><td>5 years</td></tr>
          <tr><td>Log of the emails sent (address, type, subject, outcome; never the content)</td><td>Check that an email went out</td><td>Legitimate interest</td><td>180 days</td></tr>
          <tr><td>Beta: access request (first name, last name, email, message), feedback, files attached to feature requests</td><td>Run access to the beta and improve the service</td><td>Legitimate interest</td><td>Request that did not become an account: 1 year after the decision; handled feedback: 2 years (lifetime of the account if it earned you points); files: 1 year after the request is shipped or turned down; all deleted with the account</td></tr>
          <tr><td>Spending alerts sent</td><td>Responsible gaming: not nagging you</td><td>Legitimate interest</td><td>1 year</td></tr>
          <tr><td>Preferences (sound)</td><td>Comfort of use, stored on your device</td><td>Necessary for the service</td><td>On your device</td></tr>
        </tbody>
      </table>
      <p>We do not sell your data, use no advertising trackers and do not profile you for commercial purposes.</p>
      <h2>Who has access</h2>
      <p>
        Our hosting provider (<V>{C.host.name}</V>), our payment provider (<V>{C.paymentProvider}</V>), and our age
        verification provider (<V>{C.ageProvider}</V>), solely to provide their service. Any transfer outside the European Union is
        covered by appropriate safeguards.
      </p>
      <h2>Connection log</h2>
      <p>
        Every attempt to sign in to your account, successful or not, is recorded: date and time, IP address, browser, sign-in
        method, outcome. We never keep your password, your sign-in tokens or the email address typed in. French law (LCEN,
        art. 6-II, and decree no. 2021-1362) requires us to keep this data for 1 year so that we can hand it to the authorities
        that request it; it also helps protect your account. It is deleted automatically after a year, and kept until then
        even if you delete your account. Only our administrators can access it, to answer a judicial or administrative
        requisition or to handle a security incident.
      </p>
      <WithFlag flag="retainDeletedIdentity">
        <h2>After you close your account</h2>
        <p>
          When you delete your account, it is anonymised at once. French law (LCEN, art. 6-II, and decree no. 2021-1362)
          nevertheless requires us to keep the information you gave when signing up: your email address, your username, your
          Google identifier if you used it, the date the account was created and, if you were a creator, your creator handle and
          name. It is kept encrypted, separately, for 1 year after the account is closed, only to answer a request from a judicial
          authority, then deleted automatically. It is used for nothing else; only our administrators can decrypt it, stating a
          reason, and every access is logged. Your password is never kept.
        </p>
      </WithFlag>
      <WithFlag flag="dsa">
        <h2>Reports of illegal content (Digital Services Act)</h2>
        <p>
          When you report content through the form of the <Link href="/dsa">/dsa</Link> page, with or without an account, we process your name,
          your e-mail address, your explanation, the address of the content and, for a private message, a copy of that message. When a
          moderation decision concerns you, we keep the statement of reasons sent to you, and any complaint you lodge against it.
          Purpose: handling reports and complaints, informing you of the decision. Legal basis: legal obligation (Regulation (EU)
          2022/2065, art. 16, 17 and 20). Retention: one year after the decision; the moderation log, five years. Who sees it: our
          moderators only; the person reported never learns who reported them. If you delete your account, your name and address are
          removed from the reports you filed. These data are included in the download of your data.
        </p>
      </WithFlag>
      <WithFlag flag="modelReleases">
        <h2>People depicted in collections</h2>
        <p>
          When a creator submits a collection or adds a photo to a live collection, they list each person depicted (name or
          alias) and certify that the person is an adult and gave their written consent. They may attach each person’s signed
          model release. This information comes from the creator: the people depicted are not necessarily OnlyCase members.
        </p>
        <p>
          Signed releases are encrypted as soon as they are received, with a key that is kept in none of our backups. Only our
          moderators can open one, stating a reason (a report, a check, a request from an authority); every opening is logged.
          They are disclosed only to authorities that lawfully request them.
        </p>
        <p>
          We keep them as long as the photos remain accessible on OnlyCase, then 6 years, the limitation period for offences
          under French law (art. 8 of the Code of Criminal Procedure), including distributing a person’s image without their
          consent (art. 226-1 and 226-2-1 of the Criminal Code): they then serve as evidence, for the person depicted as well as for us.
        </p>
        <p>
          A person depicted can exercise their rights by writing to <V>{C.dpoEmail}</V>. If they withdraw their consent or
          dispute their presence in a collection, they can also report the collection (“Report content”): we review the request
          as a priority and remove the photos whose distribution their consent does not, or no longer, covers. The attestation
          and the release are then kept for the period above, as evidence.
        </p>
      </WithFlag>
      <h2>Your rights</h2>
      <p>
        Access, rectification, erasure, restriction, objection and portability. You can download your data from your profile
        (“Download my data”). For anything else, write to <V>{C.dpoEmail}</V>; we reply within one month. You can also
        lodge a complaint with the CNIL (cnil.fr). Some data (billing, proof of draws, connection log) must be kept despite an erasure request.
      </p>
      <h2>Security</h2>
      <p>Encrypted connections, append-only draw log, photos served only to their owner.</p>
      <h2>Language</h2>
      <p>This policy is written in French; translations are provided for your convenience. If the versions differ, the French version prevails, without prejudice to the mandatory consumer protection rules that apply to you, in particular those of your country of residence.</p>
    </>
  ),

  cookies: (
    <>
      <p>
        {C.brand} <b>uses no advertising, analytics or tracking cookies</b>. We therefore have no consent
        banner.
      </p>
      <h2>What is stored on your device</h2>
      <table>
        <thead><tr><th>Name</th><th>Type</th><th>Purpose</th><th>Duration</th></tr></thead>
        <tbody>
          <tr><td><code>oc_session</code></td><td>Cookie</td><td>Keep you signed in (strictly necessary cookie, not accessible to JavaScript)</td><td>30 days maximum, or until sign-out</td></tr>
          <tr><td><code>oc_oauth</code></td><td>Cookie</td><td>Secure the Google sign-in (temporary cookie, only during sign-in)</td><td>10 minutes</td></tr>
          <WithFlag flag="twoFactor"><tr><td><code>oc_2fa</code></td><td>Cookie</td><td>Hold a sign-in that still has to be confirmed with the two-factor code (not accessible to JavaScript)</td><td>10 minutes</td></tr></WithFlag>
          <tr><td><code>oc_locale</code></td><td>Cookie</td><td>Remember the interface language you chose (or your account&apos;s, when you sign in)</td><td>1 year</td></tr>
          <tr><td><code>oc_age</code></td><td>Cookie</td><td>Remember that you confirmed being 18 or older on the public pages (only when the age gate is on)</td><td>1 year</td></tr>
          <WithFlag flag="referrals"><tr><td><code>oc_ref</code></td><td>Cookie</td><td>Keep the code of the referral link you followed, to reward the person who invited you if you create an account (only set when you arrive through such a link, not accessible to JavaScript)</td><td>30 days</td></tr></WithFlag>
          <tr><td><code>oc-sound</code></td><td>Local storage</td><td>Remember your choice to turn sound on or off</td><td>Until deleted</td></tr>
          <tr><td><code>oc-theme</code></td><td>Local storage</td><td>Remember the interface colours and light or dark mode (a combination is picked at random on the first visit)</td><td>Until deleted</td></tr>
          <WithFlag flag="combat"><tr><td><code>oc-combat-deck</code></td><td>Local storage</td><td>Remember the combat deck you are building</td><td>Until deleted</td></tr></WithFlag>
          <WithFlag flag="clientErrors"><tr><td><code>oc_client_errors</code></td><td>Session storage</td><td>Keep fingerprints of the technical errors already reported from this tab, to send each one only once (no personal data)</td><td>Until the tab is closed</td></tr></WithFlag>
          <tr><td><code>oc-ui</code>, <code>oc-irc-theme</code>, <code>oc-chan-style</code>, <code>oc-forum-…</code>, <code>skb-…</code></td><td>Local storage</td><td>Interface comparator reserved for the moderation team: the chosen version and its display preferences</td><td>Until deleted</td></tr>
        </tbody>
      </table>
      <p>These items are necessary for the service or purely functional, and exempt from consent. You can delete them in your browser settings.</p>
      <h2>Third-party services</h2>
      <p>
        Our pages load no third-party content: scripts, fonts and images are served by {C.brand}. If you choose to sign in with Google, or verify
        your identity to become a creator, you are redirected to that provider&apos;s site, which sets its own cookies under its own policy.
      </p>
    </>
  ),

  "jeu-responsable": (
    <>
      <h2>What you should know</h2>
      <ul>
        <li>The result of each case is random: nothing guarantees you will get a specific photo.</li>
        <li>Photos and shards have no cash value and cannot be resold.</li>
        <li>Opening cases is paid entertainment: only spend what you can afford to lose.</li>
        <li>Access forbidden to minors.</li>
      </ul>
      <h2>Published odds</h2>
      <p>These figures are read live from the configuration of every draw currently on sale. “Actual rate” is the long-term rate once pity is included.</p>
      <Suspense fallback={<p>Loading odds…</p>}><Odds /></Suspense>
      <p>
        <b>Crafting a case:</b> shards can be exchanged for a free opening of a case from the same collection. It follows the
        same odds and the same verifiable draw as a purchased opening. Its cost (shown above, and on the collection page before you
        confirm) is ten times the average shards a duplicate of that case yields.
      </p>
      <p>
        <b>Pity:</b> within a drawn rarity, photos you don’t own yet are prioritized. Observed statistics are public in the “Fairness” tab.
      </p>
      <Suspense fallback={null}><FoilOdds><p>
        <b>Foil:</b> independently of the rarity, every opening has a {FOIL_CHANCE * 100}% chance of giving the foil (shiny) version of
        the photo. It is part of the same verifiable draw.
      </p></FoilOdds></Suspense>
      <h2>Verifiable draw</h2>
      <p>
        Before your draws, we publish the hash of our secret seed. Each draw is computed with it and your client
        seed; the seed is revealed at rotation, and you can recompute all your draws.
      </p>
      <h2>Your control tools</h2>
      <ul>
        <li><b>Weekly spending limit</b>, to be set in your profile: you can lower it at any time with immediate effect, and a raise only applies after a 48-hour reflection delay.</li>
        <li><b>Self-exclusion</b> for 7, 30, 90 or 180 days from your profile: purchases and crafts are blocked and it cannot be lifted early.</li>
        <li>Full history of your openings and spending in your profile.</li>
        <li>Export of your data and the option to request closure of your account.</li>
      </ul>
      <h2>Need help?</h2>
      <p>
        If you feel you are spending more than planned, take a break and talk about it. In France: <b>Joueurs Info Service</b>,{" "}
        09 74 75 13 13 (not premium-rate, 7 days a week), joueurs-info-service.fr. You can also write to us at <V>{C.email}</V> to
        have your account closed.
      </p>
    </>
  ),

  "conditions-createurs": (
    <>
      <h2>1. Who can become a creator</h2>
      <p>
        Any adult whose identity and adulthood have been verified. Creator mode can be turned on and off at any time from
        the “Creator” area; when you turn it off, your drops are withdrawn from sale, but photos already obtained by members remain theirs.
      </p>
      <h2>2. Your content</h2>
      <ul>
        <li>You certify that you hold all rights to the photos you publish.</li>
        <li>All persons depicted are adults and have given their written consent to the publication and sale of their image. You keep these records and provide them on request.</li>
        <li>Forbidden: any content involving a minor, that is non-consensual, violent, discriminatory, or that infringes the privacy or rights of a third party.</li>
        <WithFlag flag="modelReleases">
          <li>
            Each time you submit a collection, and with each photo you add to a live collection, you list in the studio every
            person depicted (name or alias) and certify that they are an adult and gave their written consent. A false
            attestation is a serious breach (section 5). You may upload each person’s signed release: it is encrypted as soon
            as it is received and only our moderators can open it, for a stated reason, every opening being logged. You still
            keep the originals.
          </li>
          <li>You tell the people depicted that their name or alias and their release are passed on to OnlyCase, and point them to our privacy policy.</li>
        </WithFlag>
        <li>A collection’s cover image is public: it must not be explicit.</li>
      </ul>
      <h2>3. Collections, rarities and prices</h2>
      <p>
        You choose the rarity of each photo and the price of each draw (from €0.99 to €99.99 per opening; the bundle of 10 costs between 5 and 10 times that price).
        Probabilities are computed automatically from the rarities used and are public. Once the collection is published, its photos and their
        rarities are frozen to guarantee draw fairness; the price remains editable. You cannot buy your own draws.
      </p>
      <h2>4. Compensation</h2>
      <p>
        You receive <V>[80 %]</V> of the price paid by members, excluding taxes and payment provider fees. Payout terms and schedule:{" "}
        <V>[to be defined]</V>. The amount shown in your area is indicative until payouts are live.
      </p>
      <h2>5. Moderation and sanctions</h2>
      <p>
        We may remove content, suspend a collection or close an account in case of breach, a well-founded report or a request from an authority.
        See “Report content”.
      </p>
    </>
  ),

  signalement: (
    <>
      <p>
        We quickly remove any illegal content. If you see a photo of you posted without your consent, that depicts a
        minor, or that is illegal or infringing, report it.
      </p>
      <h2>How to report</h2>
      <p>Write to <V>{C.abuseEmail}</V> stating:</p>
      <ul>
        <li>the title and number of the photo and its series (or the page address);</li>
        <li>the reason for the report (lack of consent, minor, infringement, other);</li>
        <li>your name and a way to reply to you (required for a removal request based on your rights).</li>
      </ul>
      <h2>What happens next</h2>
      <p>
        We acknowledge receipt, immediately remove manifestly illegal content, then review the situation with the
        creator. Content involving a minor is removed without delay and forwarded to the authorities (PHAROS, internet-signalement.gouv.fr).
      </p>
      <h2>Intimate content shared without consent</h2>
      <p>
        If an intimate photo of you is circulating without your consent, write to us: we remove it as a priority. You can also
        contact the Point de contact platform (pointdecontact.net) or 3018 (the helpline for victims of cyberviolence in France).
      </p>
    </>
  ),
};
