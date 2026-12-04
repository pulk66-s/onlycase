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
        <li>Duplicates can be turned into shards ✦, which you can spend to craft a case from the same collection: a free opening, drawn at random like any other.</li>
        <li>Photos, shards and other items have <b>no monetary value</b>: they cannot be sold, resold or refunded in cash. Only spare copies of photos can be swapped between members, as set out in section 9; shards never move from one account to another (see the Terms of Sale, section 8).</li>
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
      <h2>9. Trades between members</h2>
      <ul>
        <li>
          <b>Optional.</b> Trading is off until you turn it on in the “Trades” area, and you can turn it off at any time: your open
          offers, sent and received, are then withdrawn. You can trade only with members who have turned trading on too, whose age
          is verified, whose account is not suspended, and with whom there is no block in either direction.
        </li>
        <li>
          <b>What can be traded.</b> Only spare copies: you always keep at least one copy of every photo. A foil copy can be
          offered as such and stays foil for its new holder. Bonus photos, photos removed by moderation or still awaiting review,
          and photos of a collection that is neither live nor archived (draft, in review, suspended) can never be traded.
        </li>
        <li>
          <b>Photos for photos.</b> Each side gives at least one photo and at most 5. A trade involves no money, no shards and no
          other consideration; one-way gifts are not possible.
        </li>
        <li>
          <b>Offers.</b> An offer is valid for 7 days. You can have at most 10 offers awaiting an answer, and the number of offers
          and acceptances is limited over time. The recipient accepts or declines; the sender can withdraw it until then.
          Everything is checked again at acceptance: either every copy changes hands, or none does.
        </li>
        <li>
          <b>What a trade transfers.</b> The copy received gives the same private right of access and viewing as a copy
          obtained by opening a case (see the legal notice), and nothing more: no right to copy, distribute or resell the photo.{" "}
          <V>[À DÉCIDER: creators’ agreement to a photo changing hands without a new sale (image rights, compensation), see LEGAL_TODO]</V>
        </li>
        <li>
          <b>No sale, inside or outside {C.brand}.</b> It is forbidden to sell or buy photos, copies, trades or accounts, or to
          ask for or offer any payment or advantage of monetary value (money, gift cards, crypto-assets, services, etc.) in
          exchange for a trade, whether on {C.brand} or elsewhere (other sites, social networks, messaging apps).
        </li>
        <li>
          <b>Sanctions.</b> In case of breach, and according to its seriousness, we may give a warning, withdraw your access to
          trades, suspend your account temporarily or close it. Any suspension or closure withdraws your open offers.{" "}
          <V>[À DÉCIDER: today the moderation tools only allow a ban (account suspension); warnings and a trade-only restriction must be built, and the fate of photos obtained through a sale outside the platform decided]</V>
        </li>
        <li>We may suspend trading for all members at any time (maintenance, abuse, legal requirement); copies already received are kept.</li>
      </ul>
      <h2>10. How {C.brand} works</h2>
      <p>
        Who sells the cases, the role of {C.brand}, and how creators and cases are listed and ranked are explained on the
        page “How {C.brand} works” (Article L.111-7 of the French Consumer Code).
      </p>
      <h2>11. Language</h2>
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
      <h2>8. Shards ✦ and crafting</h2>
      <p><b>How shards are earned.</b></p>
      <ul>
        <li>
          Each time an opening gives you a photo you already own (a duplicate), the extra copy joins your collection. A duplicate
          yields shards of that photo’s collection <b>only once</b>: when you decraft it (see below), not when it is drawn. The
          number depends on the rarity: the creator sets it before the collection is published, it is shown in the odds table of the “Responsible play and odds”
          page (“Shards per duplicate”) and on the collection page, and it can no longer change once the collection is published.
        </li>
        <li>
          The duplicate itself stays in your collection. You can keep it, trade it (Terms of Use, section 9) or turn it into
          shards (“decrafting”): each spare copy then gives the shards of a duplicate of its rarity. You always keep one copy of
          every photo, and foil copies are never turned into shards.
        </li>
        <li>
          Exception: a duplicate that can never be decrafted (a foil copy of a photo of which you already hold a foil copy) gives
          you its shards as soon as it is opened. A copy paid this way yields nothing more afterwards, even if it later becomes
          decraftable, including for another member after a trade: no copy is ever paid twice.{" "}
          <V>[À SYNCHRONISER: this is the rule of the “shardsOnDecraftOnly” setting, not yet switched on. While it is off, a duplicate yields its shards when drawn and again if it is decrafted. Publish this section when the setting is switched on.]</V>
        </li>
      </ul>
      <p><b>What shards are worth.</b></p>
      <ul>
        <li>
          Shards are a game unit tied to one collection: those of a collection can only be spent in that collection. They have{" "}
          <b>no monetary value</b>: they cannot be bought, sold, converted into money, refunded or used as a means of payment.
        </li>
        <li>They are strictly personal: they cannot be transferred to another account and are never part of a trade.</li>
      </ul>
      <p><b>Crafting a case.</b></p>
      <ul>
        <li>
          You can spend a collection’s shards to open one of its cases for free (“crafting”), as long as the case is on sale and
          is not one of your own. The cost is shown before you confirm: ten times the average number of shards a duplicate of
          that case yields, rounded up. It no longer changes once the case has been opened at least once, since its odds are then frozen.
        </li>
        <li>
          A crafted opening follows the same odds, the same pity and the same verifiable draw as a purchased opening, and can
          itself give duplicates and shards. It involves no payment and no invoice, and does not count towards your spending
          limit. Like a purchase, it requires a verified age and is impossible during a self-exclusion.
        </li>
      </ul>
      <p><b>When a collection is no longer on sale.</b></p>
      <p>
        If a collection or its cases are taken off sale (by the creator, by moderation, or because the creator closed their
        account), its shards stay on your account but cannot be spent on a craft until a case of that collection is on sale
        again. Spare copies of such a collection can still be turned into shards.{" "}
        <V>[À DÉCIDER: what happens to the shards of a collection permanently withdrawn (kept indefinitely, lost after a period, other compensation)]</V>
      </p>
      <p><b>Account closure and suspension.</b></p>
      <p>
        Shards are neither refunded nor transferred when your account is closed: the account is anonymised and the shard log is
        kept as proof of the draws, but no one can use it anymore. While your account is suspended you cannot access it, shards
        included; if the suspension is lifted, your balance is unchanged.{" "}
        <V>[À DÉCIDER: what happens to the shards of an account banned permanently, and whether the member is told before closure that their shards will be lost]</V>
      </p>
      <p><b>Changes.</b></p>
      <p>
        Crafting and decrafting may be suspended temporarily (maintenance, abuse); your balance is kept. We may change the
        rules for earning and spending shards for the future (for instance the craft cost); such changes are announced in
        advance and do not alter shards already earned.{" "}
        <V>[À DÉCIDER: notice period, and whether a lower value or a higher craft cost needs the members’ acceptance]</V>
      </p>
      <h2>9. Who sells the cases</h2>
      <p>
        Cases, ×10 bundles and subscriptions are sold by <V>{C.legalName}</V>, which collects the payment (through{" "}
        <V>{C.paymentProvider}</V>), issues the invoice in its own name and is responsible to you for supplying the content, the
        legal guarantee of conformity and refunds. The creator of the collection supplies the photos and receives a share of
        the price paid, set out in the creator terms.{" "}
        <V>[À DÉCIDER: legal qualification of the sale (OnlyCase reselling in its own name, or acting on behalf of the creator) and status of the creators (professionals or private individuals)]</V>{" "}
        How creators and cases are listed and ranked is explained on the page “How {C.brand} works”.
      </p>
      <h2>10. Language</h2>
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
          <tr><td>Age verification (result only)</td><td>Block access for minors</td><td>Legal obligation</td><td>Lifetime of the account</td></tr>
          <tr><td>Creators’ identity verification (result only, the documents stay with the provider)</td><td>Check who publishes photos</td><td>Legal obligation, legitimate interest</td><td>Successful check: lifetime of the account; unsuccessful: 90 days after its last update</td></tr>
          <tr><td>Purchases and amounts, invoices</td><td>Billing, spending limits, disputes</td><td>Contract, legal obligation</td><td>At least 10 years (accounting)</td></tr>
          <tr><td>Draws, collection, shards and the seeds your draws used</td><td>Run the service and prove fairness</td><td>Contract, legitimate interest</td><td>Kept with no time limit (append-only draw log), attached to an anonymised account once yours is deleted; a revealed seed no draw used: 30 days</td></tr>
          <tr><td>Trades: when you turned trading on, offers sent and received (the other member, the photos, dates and outcome)</td><td>Run trades between members, keep the trade history</td><td>Contract</td><td>Offers and history kept with no time limit today <V>[À DÉCIDER: retention period of the trade history]</V>; open offers withdrawn when you stop trading or delete your account</td></tr>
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
      <h2>Trades between members</h2>
      <p>
        Nothing is shown to other members until you turn trading on. Once it is on, only members who have turned it on too
        (verified adults, accounts not suspended, no block between you) can see:
      </p>
      <ul>
        <li>
          when they look for a partner in a collection: your username, your spare copies in that collection (number, title,
          rarity and collection of the photo, and whether the copy is foil) and, for each of their own spare copies, whether you
          already own that photo;
        </li>
        <li>in an offer between you: your username, the photos of the offer, its dates and its outcome.</li>
      </ul>
      <p>
        They never see your email address, how many copies you hold, your shards, your purchases or your spending. They only see
        the image of a photo they own themselves; otherwise only its number, title and rarity. A member who types your username
        in an offer gets the same answer whether you do not exist, do not trade or have blocked them. When you stop trading,
        you disappear from these lists and your open offers are withdrawn; after your account is deleted, the other members see
        an anonymised name in their trade history.
      </p>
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
        <thead><tr><th>Name</th><th>Purpose</th><th>Duration</th></tr></thead>
        <tbody>
          <tr><td><code>oc-sound</code></td><td>Remember your choice to turn sound on or off</td><td>Until deleted</td></tr>
          <tr><td><code>oc_session</code></td><td>Keep you signed in (strictly necessary cookie, not accessible to JavaScript)</td><td>30 days maximum, or until sign-out</td></tr>
          <tr><td><code>oc_oauth</code></td><td>Secure the Google sign-in (temporary cookie, only during sign-in)</td><td>10 minutes</td></tr>
          <tr><td><code>oc_age</code></td><td>Remember that you confirmed being 18 or older on the public pages (only when the age gate is on)</td><td>1 year</td></tr>
        </tbody>
      </table>
      <p>These items are necessary for the service or purely functional, and exempt from consent. You can delete them in your browser settings.</p>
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

  fonctionnement: (
    <>
      <p>
        This page explains who does what on {C.brand}, who sells you the cases and how creators and cases are listed and
        ranked (Article L.111-7 of the French Consumer Code). It completes the Terms of Use and the Terms of Sale.
      </p>
      <h2>1. Who does what</h2>
      <ul>
        <li>
          <b>{C.brand}</b> (<V>{C.legalName}</V>) runs the platform: hosting, payment, draws, moderation and customer service.
        </li>
        <li>
          <b>Creators</b> are adult members who publish collections of photos. They choose the rarities, the shards per duplicate,
          the odds (within the platform’s rules) and the prices. A collection only goes on sale after a moderator has approved it.
        </li>
        <li><b>Members</b> open cases, collect photos and can swap their spare copies with each other.</li>
      </ul>
      <h2>2. Who sells you the cases</h2>
      <p>
        Every case, ×10 bundle and subscription is sold by <V>{C.legalName}</V>: it collects your payment, issues the invoice in
        its own name and is responsible to you for supplying the content, the legal guarantee of conformity and refunds (Terms of
        Sale). The creator supplies the photos and receives a share of the price paid, set out in the creator terms.{" "}
        <V>[À DÉCIDER: legal qualification of the sale (reselling in its own name or acting on behalf of the creator) and status of the creators (professionals or private individuals); if creators may be private individuals, say so here]</V>
      </p>
      <p>
        A trade between members is a swap of photos with no payment: {C.brand} provides the tool and its safeguards (Terms of
        Use, section 9).
      </p>
      <h2>3. How a creator and their cases are listed</h2>
      <ul>
        <li>
          A creator appears once they are an adult, their identity has been verified, they have accepted the creator terms and
          a moderator has approved one of their collections. Listing is free: {C.brand} is only paid through its share of the
          price of each sale.
        </li>
        <li>
          A case is listed while it is on sale, its collection is published and its creator is active. It disappears when the
          creator takes it off sale or turns creator mode off, when moderation suspends the collection or the account (illegal
          content, breach of the terms, well-founded report) or when the creator closes their account. Members keep the photos
          they already own.
        </li>
      </ul>
      <h2>4. How they are ranked</h2>
      <ul>
        <li>
          <b>Explore, default order:</b> every case on sale, most recently created first. You can sort by relevance, newest,
          price (ascending or descending) or name. Filters (type, price, new in the last 30 days, your collection, your
          subscriptions, cases you can craft with your shards) only narrow the list; they never change the order.
        </li>
        <li>
          <b>Search:</b> “relevance” only measures how the text you type matches, ignoring case and accents. A name that starts
          with your search comes before a name that merely contains it; a case found through its own name comes before one found
          through its collection’s title, then through its creator’s name. Equal matches: most recent first (cases and
          collections) or alphabetical order (creators).
        </li>
        <li>
          <b>Favourites:</b> the cases you starred, most recently starred first.
        </li>
        <li>
          <b>“Recommended for you”:</b> a short selection computed for you from collections you started and have not finished
          (the further along, the higher), creators whose cases you have opened, cases that many different members opened with a
          paid purchase or subscription over the last 30 days (each member counted once, whatever they spent), and cases created
          in the last 14 days. Finished collections and your own cases are left out, and no creator has more than two cases in
          the selection.
        </li>
        <li>
          <b>Top creators:</b> three rankings, over 7 days, 30 days or all time: “Most collected” (collections completed by the
          creator’s fans), “Crushes” (members who starred at least one of their cases) and “New talents” (creators who joined
          less than 90 days ago, by number of distinct collectors). A creator needs at least 3 distinct fans to appear; the creator’s
          own account, the {C.brand} team’s accounts and suspended or deleted accounts never count as fans; ties are broken in alphabetical
          order; the ranking is computed again every day at 6 am (Paris time). Amounts spent, number of cases bought, shards and
          paid subscriptions never count. The details are under “How is it calculated?” in the Top.
        </li>
        <li>
          <b>Creators directory</b> (public page): creators whose identity is verified first (earliest verified first), then
          the others; ties in alphabetical order. On a creator’s page, collections are shown newest first.
        </li>
      </ul>
      <h2>5. No paid placement</h2>
      <p>
        No creator can pay, or give {C.brand} any advantage, to be listed, ranked higher or featured: no position is sponsored
        and there is no advertising. The share of the price {C.brand} receives plays no part in any ranking. During the closed
        beta, the demo creators whose name starts with “[Bot]” are run by {C.brand} itself; they are listed and ranked under the
        same rules as the others.
      </p>
      <h2>6. Reviews</h2>
      <p>
        {C.brand} publishes no customer reviews or ratings of creators or cases. A favourite (★) is a personal bookmark; the Top
        only counts how many members starred a creator’s cases.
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
