import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { COMPANY as C, type LegalSlug } from "@/lib/legal/company";
import { FOIL_CHANCE } from "@/lib/draw/foil";
import { FoilOdds, Odds } from "./odds";
import { WithFlag, WithKycProvider, WithoutFlag } from "./with-flag";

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
        <li>Duplicates can be turned into shards ✦, which you can spend to craft a case from the same collection: a free opening, drawn at random like any other.</li>
        <li>Photos, shards and other items have <b>no monetary value</b>: they cannot be sold, resold or refunded in cash. <WithFlag flag="trading"> Only spare copies of photos can be swapped between members, as set out in section 4c.</WithFlag><WithoutFlag flag="trading"> They cannot be traded between members.</WithoutFlag> Shards never move from one account to another (see the Terms of Sale, section 8).</li>
        <li>Every draw is verifiable thanks to a cryptographic seed system; you can check it at any time.</li>
      </ul>
      {/* DRAFT for the lawyer (LEGAL_TODO, free cases): src/server/subscriptions.ts, src/server/streaks.ts, src/lib/streak.ts, src/lib/creator-rules.ts. */}
      <h2>4a. Cases offered by creators</h2>
      <p>
        A creator can give you cases from one of their collections through a free subscription: at 0 €, it credits you a fixed number
        of cases each period (1 to 90 days), with no payment and no invoice, until you cancel it or the creator withdraws it.
      </p>
      <WithFlag flag="streaks">
        <p>
          They can also set streak goals. A streak counts the consecutive calendar days (Paris time) on which you check in on their
          page, once a day at most: it counts visits, never spending, and starts again from zero if you miss a day. When your streak
          reaches a goal (2 to 365 days), you receive the number of cases set (1 to 10), once per streak or, if the creator chose
          so, at every new multiple of that length. You cannot keep a streak on your own page.
        </p>
      </WithFlag>
      <ul>
        <li>Cases offered have <b>no monetary value</b>: they cannot be sold, given to another member, converted into money or shards ✦, or refunded. Each opening is an ordinary draw, with the same probabilities as a purchased case.</li>
        <li>They only open in the collection chosen by the creator, and only while that collection is on sale: if it is taken off sale (by its creator or by moderation) or the creator’s account is closed, they can no longer be opened. If the collection is withdrawn for good, unopened offered cases are lost: they have no value and give rise to no compensation.</li>
        <li>The creator can change or withdraw a free subscription or a streak goal at any time. A withdrawn goal no longer gives cases; a withdrawn free subscription no longer credits any from the end of the current period; a changed goal only applies going forward. Cases already earned or credited remain yours.</li>
        <li>They have no expiry date. You cannot use them while your account is suspended, and they are lost when it is deleted.</li>
        <li>Receiving or opening offered cases requires an age check and is impossible during a self-exclusion.</li>
      </ul>
      <WithFlag flag="referrals">
        {/* DRAFT for the lawyer (LEGAL_TODO, referrals): src/server/referrals.ts, src/lib/referral.ts (REFERRAL_CREDITS, MAX_REWARDED_REFERRALS). */}
        <h2>4b. Referrals</h2>
        <p>
          Every member has a personal referral link. When someone creates an account through that link (or after a beta access
          request made through it) and then verifies their email address, the referrer receives 1 referral credit, offered by{" "}
          {C.brand}. A person can only be referred once, and a member receives credits for 50 referred accounts at most. The
          referred person does not receive a credit.
        </p>
        <ul>
          <li>A credit opens one case of any collection on sale for free, except your own: an ordinary draw, with the same probabilities as a purchased case. Opening requires an age check and is impossible during a self-exclusion.</li>
          <li>Referral credits have <b>no monetary value</b>: they are personal and cannot be sold, assigned, transferred to another account, converted into money or shards ✦, or refunded. They have no expiry date and are lost when the account is deleted.</li>
          <li>No credit is given to a referrer whose account is suspended or deleted.</li>
          <li>Referrals must be fair: creating or having others create fake, multiple or sham accounts, or referring yourself through another account, is forbidden. In case of abuse, we may suspend or close the accounts involved (section 6); unused credits are then lost.</li>
          <li>We may change or end the referral programme at any time; credits already received remain usable.</li>
        </ul>
      </WithFlag>
      <WithFlag flag="trading">
  <h2>4c. Trades between members</h2>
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
          </li>
          <li>
            <b>No sale, inside or outside {C.brand}.</b> It is forbidden to sell or buy photos, copies, trades or accounts, or to
            ask for or offer any payment or advantage of monetary value (money, gift cards, crypto-assets, services, etc.) in
            exchange for a trade, whether on {C.brand} or elsewhere (other sites, social networks, messaging apps).
          </li>
          <li>
            <b>Sanctions.</b> In case of breach, we may suspend your account temporarily or close it; any suspension or
            closure withdraws your open offers.
          </li>
          <li>We may suspend trading for all members at any time (maintenance, abuse, legal requirement); copies already received are kept.</li>
        </ul>
      </WithFlag>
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
      <WithFlag flag="beta">
        {/* DRAFT for the lawyer (LEGAL_TODO, beta): src/lib/flags.ts, src/server/access-requests.ts, src/server/payments.ts and test-budget.ts (play money), src/server/beta-score.ts. */}
        <h2>7a. Beta service</h2>
        <p>
          {C.brand} is currently a private beta: access is granted on request, after each request is reviewed by hand.
        </p>
        <ul>
          <li>The service is under development: features may be added, changed, suspended or removed at any time, without notice.</li>
          <li>Its availability is not guaranteed: interruptions, errors and frequent updates are possible during the beta.</li>
          <li>As long as payment is shown as simulated (the “Payment simulated” notice under the purchase buttons), no real payment is requested or charged: purchases are made with play money, which has no value, and give rise to no invoice and no refund. </li>
          <li>Everything obtained during the beta (cases, photos, shards ✦, credits, offered cases, beta points) has no monetary value and will be deleted at the end of the beta, with no conversion or compensation of any kind: the public service will start with clean data.</li>
          <WithFlag flag="betaScore">
            <li>Beta points (rated feedback, accepted feature requests<WithFlag flag="quests">, quests</WithFlag>) reward your participation; they have no monetary value and cannot be assigned or converted. Any rewards linked to these points have no monetary value either.</li>
          </WithFlag>
          <li>By sending us feedback or an idea, you allow us to use it free of charge, solely to improve the service.</li>
          <li>The end of the beta or the opening to the public may come with new terms, which you will be asked to accept.</li>
        </ul>
      </WithFlag>
      <h2>8. Changes to these terms</h2>
      <p>We may update these terms; significant changes will be notified to you in advance. French law applies, without prejudice to the consumer protection rules of your country of residence.</p>
            <h2>9. How {C.brand} works</h2>
      <p>
        Who sells the cases, the role of {C.brand}, and how creators and cases are listed and ranked are explained on the
        page “How {C.brand} works” (Article L.111-7 of the French Consumer Code).
      </p>
      <h2>10. Language</h2>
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
      {/* DRAFT for the lawyer (LEGAL_TODO, subscription clause): src/server/subscriptions.ts, src/server/purchases.ts (confirmSubscriptionPayment), src/lib/creator-rules.ts, src/server/account-deletion.ts. */}
      <h2>2a. Subscriptions</h2>
      <p>
        A creator can offer subscriptions to one of their collections: each period (1 to 90 days), the subscription credits you a
        fixed number of cases from that collection (1 to 30), to open whenever you like; each opening is an ordinary draw. A
        period costs between €0.99 and €199.99 including taxes. Free subscriptions (0 €) are covered by the terms of use (section 4a).
      </p>
      <ul>
        <li><b>Subscribing.</b> Before payment, a summary shows the price, the period, the number of cases per period and the renewal. The first period is paid when you subscribe and its cases are credited once the payment is confirmed. You cannot subscribe to your own collections.</li>
        <li><b>Renewal.</b> The subscription renews automatically at the end of each period, for a period of the same length, at the same price and with the same number of cases, until it is cancelled. Each period is invoiced and counts towards your weekly spending limit.</li>
        <li><b>Price.</b> The price, period and number of cases of your subscription are those shown when you subscribed. The creator may change their offer at any time, but the changes only apply to new subscribers: your terms do not change as long as your subscription continues. If you subscribe again after your subscription ended, the terms then in force apply.</li>
        <li><b>Cancellation.</b> You can cancel at any time from your profile, free of charge and without giving a reason. Cancellation takes effect at the end of the current period, already paid: no new period is charged and the current period is not refunded. Until that date, you can undo your cancellation. A subscription whose first period was never paid ends at once.</li>
        <li><b>Unopened cases.</b> Credited cases remain yours after the cancellation or end of the subscription. They have no expiry date and open whenever you like, as long as the collection is on sale. They are not refunded, except in the cases set out in section 4.</li>
        <li><b>Offer withdrawn by the creator.</b> The creator can withdraw their offer at any time: it is no longer offered, and current subscriptions end at the end of their current period, with no new charge. The same applies if their account is closed.</li>
        <li><b>Other endings.</b> The subscription also ends instead of renewing if the collection is no longer on sale, if you are self-excluded, if the renewal would exceed your spending limit, if the renewal payment fails, or if your account is suspended or deleted. You are told by email, with the reason and a reminder that the cases already credited remain usable (unless your account was deleted).</li>
        <li><b>Withdrawal.</b> The waiver in section 3 applies to paid subscriptions.</li>
      </ul>
      <WithFlag flag="subscriptionCancellation">
        <p>
          <b>Online cancellation.</b> In accordance with Article L.215-1-1 of the French Consumer Code, the “Cancel your subscription”
          function is available from your profile and through the “Cancel a subscription” link at the bottom of every page. It shows a
          summary (subscription, price, reference, email address the confirmation will be sent to, date and time the cancellation
          takes effect, its effects), then the “Confirm the cancellation” button. You immediately receive an email confirming the date
          your cancellation was received, its reference, the date it takes effect and its effects.
        </p>
      </WithFlag>
      <h2>3. Right of withdrawal</h2>
      <p>
        In accordance with Article L.221-28, 13° of the French Consumer Code (Code de la consommation), you request immediate performance of the service and
        waive your 14-day right of withdrawal <b>once the content is delivered</b>, since it is supplied right away.
        Before your first purchase you must tick an express box to that effect; we keep the date of that confirmation as proof, and the reminder stays displayed next to every purchase button.
      </p>
      {/* DRAFT for the lawyer (LEGAL_TODO, refund policy): src/server/purchases.ts (confirmPayment: payment and draws in one transaction, idempotency key), src/server/subscriptions.ts, prisma/schema.prisma (PurchaseStatus). */}
      <h2>4. Refunds</h2>
      <p>
        A case is digital content not supplied on a tangible medium and delivered immediately: as soon as the payment is confirmed,
        the draws are performed, in the same operation. You asked for this immediate performance and expressly waived your right of
        withdrawal (section 3; Article L.221-28, 13° of the French Consumer Code). Consequently, <b>an opened case is never
        refunded</b>, whatever the result of the draw (duplicate, rarity, incomplete collection).
      </p>
      <p>The following remain due, because the law requires them:</p>
      <ul>
        <li><b>Legal guarantee of conformity</b> (Articles L.224-25-1 et seq. of the French Consumer Code, section 6): if content is not supplied or does not work because of a technical fault on our side (for example a drawn photo that does not display), we supply it again or bring it into conformity; if that is impossible, you can obtain a price reduction or the termination of the contract and a refund, under the conditions set by law.</li>
        <li><b>Payment errors with no case delivered</b>: the same purchase charged twice, or a payment charged without the corresponding draws being performed, is refunded in full.</li>
        <li><b>Subscriptions</b>: a period charged after your cancellation took effect or after the subscription ended is refunded; the credited and unopened cases of a paid subscription that can no longer be opened because the collection was permanently taken off sale or the creator’s account was closed are refunded pro rata to the price of the periods concerned.</li>
      </ul>
      <p>
        For any request, write to us at <V>{C.email}</V> with the purchase ID or the invoice number. The refund is made to the
        payment method used, within the time limits set by law, and gives rise to a credit note.
      </p>
      <p>
        Free openings (cases crafted with shards ✦, offered cases, referral credits) and play-money purchases during the beta give
        rise to no refund.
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
      <WithFlag flag="shardsOnDecraftOnly">
        <p><b>How shards are earned.</b></p>
        <ul>
          <li>
            Each time an opening gives you a photo you already own (a duplicate), the extra copy joins your collection. A duplicate
            yields shards of that photo’s collection <b>only once</b>: when you decraft it (see below), not when it is drawn. The
            number depends on the rarity: the creator sets it before the collection is published, it is shown in the odds table of the “Responsible play and odds”
            page (“Shards per duplicate”) and on the collection page, and it can no longer change once the collection is published.
          </li>
          <li>
            The duplicate itself stays in your collection. You can keep it<WithFlag flag="trading">, trade it (Terms of Use, section 4c)</WithFlag> or turn it into
            shards (“decrafting”): each spare copy then gives the shards of a duplicate of its rarity. You always keep one copy of
            every photo, and foil copies are never turned into shards.
          </li>
          <li>
            Exception: a duplicate that can never be decrafted (a foil copy of a photo of which you already hold a foil copy) gives
            you its shards as soon as it is opened. A copy paid this way yields nothing more afterwards, even if it later becomes
            decraftable, including for another member after a trade: no copy is ever paid twice.{" "}
          </li>
        </ul>
      </WithFlag>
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
        again. Spare copies of such a collection can still be turned into shards. If the collection is withdrawn for good, its shards can no longer be used: they have
        no value and give rise to no compensation.
      </p>
      <p><b>Account closure and suspension.</b></p>
      <p>
        Shards are neither refunded nor transferred when your account is closed: the account is anonymised and the shard log is
        kept as proof of the draws, but no one can use it anymore. While your account is suspended you cannot access it, shards
        included; if the suspension is lifted, your balance is unchanged. An account closed for good loses its shards, with no compensation.
      </p>
      <p><b>Changes.</b></p>
      <p>
        Crafting and decrafting may be suspended temporarily (maintenance, abuse); your balance is kept. We may change the
        rules for earning and spending shards for the future (for instance the craft cost); such changes are announced in
        advance and do not alter shards already earned.{" "}
      </p>
      <h2>9. Who sells the cases</h2>
      <p>
        Cases, ×10 bundles and subscriptions are sold by <V>{C.legalName}</V>, which collects the payment (through{" "}
        <V>{C.paymentProvider}</V>), issues the invoice in its own name and is responsible to you for supplying the content, the
        legal guarantee of conformity and refunds. The creator of the collection supplies the photos and receives a share of
        the price paid, set out in the creator terms.{" "}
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
          <WithFlag flag="retainDeletedIdentity">
            <tr><td>After the account is closed: email, username, Google identifier, account creation date (and, for a creator, their creator handle and name), encrypted</td><td>Answer a request from a judicial authority</td><td>Legal obligation (LCEN, art. 6-II; decree no. 2021-1362)</td><td>1 year after the account is closed, then deleted automatically</td></tr>
          </WithFlag>
          <tr><td>Age verification (result only)</td><td>Block access for minors</td><td>Legal obligation</td><td>Lifetime of the account</td></tr>
          <tr><td>Creators’ identity verification (result only, the documents stay with the provider)</td><td>Check who publishes photos</td><td>Legal obligation, legitimate interest</td><td>Successful check: lifetime of the account; unsuccessful: 90 days after its last update</td></tr>
          <tr><td>Purchases and amounts, invoices</td><td>Billing, spending limits, disputes</td><td>Contract, legal obligation</td><td>At least 10 years (accounting)</td></tr>
          <tr><td>Draws, collection, shards and the seeds your draws used</td><td>Run the service and prove fairness</td><td>Contract, legitimate interest</td><td>Kept with no time limit (append-only draw log), attached to an anonymised account once yours is deleted; a revealed seed no draw used: 30 days</td></tr>
          <WithFlag flag="trading"><tr><td>Trades: when you turned trading on, offers sent and received (the other member, the photos, dates and outcome)</td><td>Run trades between members, keep the trade history</td><td>Contract</td><td>Offers and history kept with no time limit today; open offers withdrawn when you stop trading or delete your account</td></tr></WithFlag>
          <tr><td>Private messages</td><td>Talk with creators</td><td>Contract</td><td>Deleted with your account; otherwise 3 years after the conversation’s last message, unless it is the subject of a report</td></tr>
          <tr><td>Reports (sent by you or about you), with a copy of the reported message</td><td>Moderate the platform, handle illegal content</td><td>Legal obligation, legitimate interest</td><td>Until the decision, then 1 year; 5 years for a message reported as a threat or as endangering a minor</td></tr>
          <WithFlag flag="modelReleases">
            <tr><td>People depicted in collections: name or alias given by the creator, the creator’s attestation that they are adults and consented (date, version of the text), signed model release if the creator uploads it, log of who opened it</td><td>Prove that the people depicted are adults and consented, handle reports, answer the authorities</td><td>Legal obligation, legitimate interest (establishing and defending rights)</td><td>As long as the collection’s photos remain accessible on OnlyCase, including in members’ collections, then 6 years; deleted with a collection draft that was never published</td></tr>
          </WithFlag>
          <tr><td>Log of moderation actions</td><td>Prove moderation decisions if they are disputed</td><td>Legitimate interest</td><td>5 years</td></tr>
          <tr><td>Log of the emails sent (address, type, subject, outcome; never the content)</td><td>Check that an email went out</td><td>Legitimate interest</td><td>180 days</td></tr>
          <tr><td>Beta: access request (first name, last name, email, desired username, wish to publish collections, message, language, referrer if any), feedback (message, type, tab, browser), files attached to feature requests</td><td>Run access to the beta and improve the service</td><td>Legitimate interest</td><td>Request that did not become an account: 1 year after the decision; handled feedback: 2 years (lifetime of the account if it earned you points); files: 1 year after the request is shipped or turned down; all deleted with the account</td></tr>
          <tr><td>Spending alerts sent</td><td>Responsible gaming: not nagging you</td><td>Legitimate interest</td><td>1 year</td></tr>
          <tr><td>Preferences (sound)</td><td>Comfort of use, stored on your device</td><td>Necessary for the service</td><td>On your device</td></tr>
        </tbody>
      </table>
      <p>We do not sell your data, use no advertising trackers and do not profile you for commercial purposes.</p>
      <h2>Who has access</h2>
      <p>
        Our hosting provider (<V>{C.host.name}</V>), our payment provider (<V>{C.paymentProvider}</V>), and our age
        verification provider (<V>{C.ageProvider}</V>)<WithKycProvider provider="didit">, as well as our creators’ identity
        verification provider (Didit, see below)</WithKycProvider>, solely to provide their service. Any transfer outside the
        European Union is covered by appropriate safeguards.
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
      <WithFlag flag="trading">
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
      </WithFlag>
      <WithFlag flag="dsa">
        <h2>Retention for legal proceedings (legal hold)</h2>
        <p>
          When a judicial or administrative authority sends us a requisition or an order, or when child sexual abuse material is
          taken down, the data concerned (account, connection data, content, messages) may be kept beyond the periods given above,
          for the time of the proceedings, then goes back to its normal period. Meanwhile it is not erased, even if you delete your
          account: your account is then closed at once, and that data is erased automatically as soon as the obligation ends (GDPR,
          art. 17(3)(b) and (e)). This data is only handed to the authority that requests it, and only the person in charge of the
          platform can access it.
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
      <WithKycProvider provider="didit">
        {/* DRAFT for the lawyer (LEGAL_TODO, Didit): src/server/kyc.ts, src/server/kyc-didit.ts, src/server/account-deletion.ts, docs/RETENTION.md (KycSession). */}
        <h2>Creators’ identity verification (Didit)</h2>
        <p>
          Before submitting a collection, a creator must have their identity and adulthood verified. This verification is entrusted
          to Didit (didit.me), which acts on our behalf as a
          processor (art. 28 GDPR).
        </p>
        <ul>
          <li><b>What we send to Didit</b>: your email address, an internal identifier of your creator account (not your name) and the interface language.</li>
          <li><b>What Didit collects directly from you</b>, on its own page: a photo of your identity document and the information on it (including name, date of birth, document number), a selfie with a liveness check, and the comparison of your face with the photo on the document, to establish that you are an adult.</li>
          <li><b>What we keep</b>: only the result of the verification (successful, declined, expired or pending), its date and the session reference at Didit. Your documents, your selfie and your date of birth are never stored on our side.</li>
          <li><b>Purpose</b>: make sure every person who publishes photos is an adult and identifiable, prevent the publication of illegal content and be able to answer the authorities. <b>Legal basis</b>: legal obligation and legitimate interest.</li>
          <li><b>Retention on our side</b>: successful verification, lifetime of the account; unsuccessful verification (pending, declined or expired), 90 days after its last update, once the session has been erased at Didit. When you delete your account, we ask Didit to erase all your verification sessions and their documents.</li>
          <li><b>Retention at Didit</b>: Didit keeps this data on our behalf and according to our instructions; we only ask for a successful verification to be erased when the account is deleted.</li>
          <li><b>Transfers</b>: any transfer outside the European Union by Didit or its sub-processors is covered by appropriate safeguards (adequacy decision or standard contractual clauses).</li>
        </ul>
        <p>To exercise your rights over this data, write to <V>{C.dpoEmail}</V>: we pass your request on to Didit where needed.</p>
      </WithKycProvider>
      <WithFlag flag="beta">
        {/* DRAFT for the lawyer (LEGAL_TODO, beta access requests and feedback): src/server/access-requests.ts, src/server/beta.ts, src/server/my-world.ts, src/server/beta-score.ts, docs/RETENTION.md. */}
        <h2>Private beta: access requests</h2>
        <p>
          During the private beta, signing up goes through an access request. We process your email address, your first and last
          name, the username you would like, whether you want to publish collections, your message if any, the language of the form
          and, if you came through a referral link, the member who invited you.
        </p>
        <ul>
          <li><b>Purpose</b>: review your request (each one is reviewed by hand), email you the invitation to create your account (valid 14 days) and pre-fill your sign-up. Your first and last name are never copied to your account or shown to other members.</li>
          <li><b>Legal basis</b>: legitimate interest (keeping the beta to selected testers).</li>
          <li><b>Recipients</b>: our administrators; the platform’s manager receives each new request by email.</li>
          <li><b>Retention</b>: until the decision; if the request does not become an account, 1 year after the decision (approved or turned down), unless an invitation is still valid; if it becomes an account, until the account is deleted. As long as a turned-down request is kept, the same address cannot make a new one.</li>
        </ul>
      </WithFlag>
      <WithFlag flag="feedback">
        <h2>Beta feedback</h2>
        <p>
          When you send feedback (bug, idea or other), we record your message, its type, the tab of the app you were on and your
          browser, linked to your account.
        </p>
        <ul>
          <li><b>Purpose</b>: fix problems and improve the service<WithFlag flag="betaScore">; if we rate your feedback, award you beta points</WithFlag>. <b>Legal basis</b>: legitimate interest.</li>
          <li><b>Recipients</b>: our administrators, who also receive each piece of feedback by email, and the publisher’s internal task tracking tool, which receives your username and the type and text of the feedback.</li>
          <li><b>Retention</b>: until the feedback is handled; once handled, 2 years, or the lifetime of your account if it earned you points; in every case, deleted with your account.</li>
          <WithFlag flag="betaScore"><li><b>Leaderboard</b>: your username and beta score may appear in the beta space leaderboard, visible to other members.</li></WithFlag>
        </ul>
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
        <li><b>Members</b> open cases and collect photos<WithFlag flag="trading">, and can swap their spare copies with each other</WithFlag>.</li>
      </ul>
      <h2>2. Who sells you the cases</h2>
      <p>
        Every case, ×10 bundle and subscription is sold by <V>{C.legalName}</V>: it collects your payment, issues the invoice in
        its own name and is responsible to you for supplying the content, the legal guarantee of conformity and refunds (Terms of
        Sale). The creator supplies the photos and receives a share of the price paid, set out in the creator terms.{" "}
      </p>
      <WithFlag flag="trading">
        <p>
          A trade between members is a swap of photos with no payment: {C.brand} provides the tool and its safeguards (Terms of
          Use, section 4c).
        </p>
      </WithFlag>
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
