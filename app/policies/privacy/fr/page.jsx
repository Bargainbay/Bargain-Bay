import { CLARITY_ID, TIKTOK_PIXEL_ID } from '../../../../lib/visitor-tools';

// French version of ../page.jsx. Change one, change the other (test/policies-fr.test.mjs).
export const metadata = {
  alternates: { canonical: '/policies/privacy/fr' }, title: 'Politique de confidentialité' };

export default function PrivacyPageFr() {
  return (
    <div className="prose" lang="fr-CA">
      <h1>Politique de confidentialité</h1>
      <p style={{ fontSize: 13 }}><a href="/policies/privacy" hrefLang="en" style={{ textDecoration: 'underline' }}>English version</a></p>
      <p>
        Bargain Bay («&nbsp;nous&nbsp;», «&nbsp;notre&nbsp;»), exploitée par RS Solutions, respecte votre vie privée. La
        présente politique explique les renseignements personnels que nous recueillons lorsque vous visitez notre
        boutique en ligne ou y faites un achat, l&apos;usage que nous en faisons et vos droits en vertu de la <b>Loi sur
        la protection des renseignements personnels et les documents électroniques (LPRPDE)</b> du Canada et des lois
        ontariennes applicables.
      </p>

      <h2>Renseignements que nous recueillons</h2>
      <ul>
        <li><b>Renseignements que vous nous fournissez :</b> nom, courriel, téléphone, adresse de facturation, de livraison ou de ramassage, détails de commande, identifiants de compte et contenu de vos messages.</li>
        <li><b>Renseignements de paiement :</b> traités par notre fournisseur de paiement (Stripe). Nous ne conservons <b>pas</b> les numéros de carte complets.</li>
        <li><b>Renseignements recueillis automatiquement :</b> type d&apos;appareil et de navigateur, adresse IP, pages consultées, site référent et données d&apos;analyse semblables, au moyen de témoins et de notre plateforme de commerce électronique.</li>
      </ul>

      <h2>Comment nous utilisons vos renseignements</h2>
      <ul>
        <li>Traiter et exécuter les commandes, organiser le ramassage, la livraison ou le transport, et assurer le soutien lié à la garantie et aux retours.</li>
        <li>Communiquer avec vous au sujet de vos commandes et demandes et, avec votre consentement, vous envoyer des courriels sur les nouveaux arrivages et les offres.</li>
        <li>Exploiter, sécuriser et améliorer notre boutique, prévenir la fraude et respecter nos obligations légales, fiscales et comptables.</li>
      </ul>

      <h2>Comment nous communiquons les renseignements</h2>
      <p>Nous ne communiquons des renseignements personnels qu&apos;au besoin, avec :</p>
      <ul>
        <li>les <b>fournisseurs de services de paiement</b> (Stripe), pour percevoir le paiement;</li>
        <li><b>Plaid</b>, qui relie les comptes bancaires de notre propre entreprise à notre comptabilité (voir «&nbsp;Données bancaires de l&apos;entreprise&nbsp;» ci-dessous);</li>
        <li><b>notre infrastructure d&apos;hébergement et de commerce électronique</b>, qui traite des données en notre nom;</li>
        <li>les <b>entreprises de livraison et de transport</b>, pour vous acheminer votre commande;</li>
        <li>des <b>fournisseurs de services</b> (p. ex. outils de courriel et d&apos;analyse) tenus à la confidentialité;</li>
        <li>les <b>autorités</b>, lorsque la loi l&apos;exige.</li>
      </ul>
      <p>Nous ne vendons <b>pas</b> vos renseignements personnels.</p>

      <h2>Mesure de nos publicités</h2>
      <p>
        Lorsque vous achetez chez nous, y compris en magasin, nous pouvons transmettre à Google une version brouillée de
        votre adresse courriel ou de votre numéro de téléphone, avec le montant et la date de la vente, afin de savoir si
        une publicité a mené à la vente. Si vous vous êtes désabonné de nos courriels ou textos, vous êtes exclu.
      </p>
      <p>
        Les pages de notre boutique comportent aussi la balise publicitaire de Google. Elle peut relever une adresse
        courriel, un numéro de téléphone, un nom ou une adresse que vous saisissez ou voyez sur ces pages, même si vous
        ne terminez pas de commande, et en transmettre à Google une version brouillée afin de rapprocher les visites et
        les ventes de nos publicités. Nous ne l&apos;utilisons pas pour créer des auditoires publicitaires personnalisés.
      </p>

      {CLARITY_ID && (
        <p>
          Nous utilisons Microsoft Clarity pour voir comment les pages de notre boutique sont utilisées, y compris des
          enregistrements des clics, du défilement et des visites de pages, ainsi que les cartes thermiques qui en sont
          tirées. Ce que vous saisissez dans les formulaires est masqué. Microsoft traite ces données selon sa propre
          déclaration de confidentialité.
        </p>
      )}
      {TIKTOK_PIXEL_ID && (
        <p>
          Les pages de notre boutique comportent le pixel publicitaire de TikTok, qui indique à TikTok les pages et les
          produits consultés ou ajoutés au panier afin que nous puissions mesurer nos publicités TikTok.
        </p>
      )}

      <h2>Données bancaires de l&apos;entreprise</h2>
      <p>
        Nous utilisons Plaid Technologies, Inc. («&nbsp;Plaid&nbsp;») pour relier les <b>comptes bancaires de notre propre
        entreprise</b> à notre comptabilité. Il s&apos;agit des renseignements de compte de l&apos;entreprise, et non de
        ceux d&apos;un client : seuls nos administrateurs relient un compte, et on ne demande jamais aux clients de
        relier une banque à Bargain Bay.
      </p>
      <p>
        Par l&apos;entremise de Plaid, nous recevons les opérations de ces comptes (date, montant et description). Nous
        les utilisons pour consigner les dépenses de l&apos;entreprise, rapprocher les paiements reçus, préparer les
        déclarations fiscales et de TVH et tenir nos registres financiers. Comme nous sommes payés par virement
        électronique et d&apos;autres virements, une opération peut comprendre le nom de la personne ou de
        l&apos;entreprise qui nous a payés ou que nous avons payée; nous ne l&apos;utilisons que pour rapprocher le
        paiement d&apos;une commande ou d&apos;une facture et pour tenir nos livres.
      </p>
      <p>
        Nous ne voyons ni ne conservons jamais le nom d&apos;utilisateur ou le mot de passe bancaire de qui que ce soit;
        ils sont saisis dans la fenêtre sécurisée de Plaid. Nous ne détenons qu&apos;un jeton d&apos;accès et les données
        d&apos;opérations, protégés comme il est décrit à la section «&nbsp;Conservation et sécurité des données&nbsp;», et
        accessibles uniquement aux personnes autorisées (nos administrateurs, dont les comptes exigent une vérification
        en deux étapes, et notre comptable). Plaid traite les données selon sa propre politique de confidentialité
        (<a href="https://plaid.com/legal/" style={{ textDecoration: 'underline' }}>plaid.com/legal</a>). Nous conservons
        les registres d&apos;opérations bancaires comme documents comptables pendant six ans, comme l&apos;exige la
        législation fiscale canadienne, et supprimons la connexion bancaire lorsque nous n&apos;en avons plus besoin.
      </p>

      <h2>Témoins (cookies)</h2>
      <p>
        Notre boutique utilise des témoins et des technologies semblables pour le panier et le paiement, les sessions de
        connexion, l&apos;analyse et, avec votre consentement, le marketing. Vous pouvez gérer les témoins dans les
        paramètres de votre navigateur; certaines fonctions pourraient mal fonctionner sans eux.
      </p>

      <h2>Courriels et textos publicitaires</h2>
      <p>
        Nous n&apos;envoyons des messages publicitaires que lorsque la Loi canadienne anti-pourriel (LCAP) le permet :
        vous avez coché la case pour les recevoir, vous avez acheté chez nous au cours des 24 derniers mois, ou vous nous
        avez demandé une soumission au cours des 6 derniers mois. Les textos publicitaires ne sont envoyés que si vous
        les avez expressément demandés.
      </p>
      <p>
        <b>Chaque courriel publicitaire comporte un lien de désabonnement</b>, qui demeure fonctionnel indéfiniment. Vous
        pouvez aussi utiliser le bouton de désabonnement que votre fournisseur de courriel affiche à côté de notre nom.
        Pour les textos, répondez <b>STOP</b>. Le désabonnement est enregistré immédiatement et est permanent — un nouvel
        achat ultérieur ne vous réinscrit pas à la liste.
      </p>
      <p>
        Le désabonnement des messages publicitaires n&apos;interrompt pas les messages concernant une commande que vous
        avez passée — confirmations, factures et mises à jour de livraison. Ce ne sont pas des messages publicitaires et
        nous ne pouvons les désactiver tant qu&apos;une commande est en cours.
      </p>
      <p>
        Nous conservons un registre du moment de votre inscription ou désinscription et du libellé qui vous a alors été
        présenté, parce que la LCAP nous oblige à pouvoir démontrer pourquoi nous vous avons contacté. Vous pouvez nous
        demander le contenu de ce registre à
        {' '}<a href="mailto:sales@bargainbay.ca">sales@bargainbay.ca</a>.
      </p>

      <h2>Conservation et sécurité des données</h2>
      <p>
        Nous ne conservons les renseignements personnels que le temps nécessaire aux fins décrites ci-dessus et au respect
        des exigences légales et fiscales, puis nous les supprimons ou les rendons anonymes. Nous prenons des mesures de
        sécurité raisonnables pour protéger vos renseignements, bien qu&apos;aucune méthode de transmission ou de stockage
        ne soit sûre à 100 %.
      </p>

      <h2 id="job-applications">Candidatures</h2>
      <p>
        Si vous postulez à un emploi sur notre page Carrières, nous recevons par courriel votre nom, votre numéro
        de téléphone, votre adresse courriel, votre curriculum vitæ et tout ce que vous écrivez d&apos;autre. Nous ne
        les utilisons que pour étudier votre candidature et communiquer avec vous à ce sujet. Vous pouvez nous
        demander de les supprimer en tout temps aux coordonnées ci-dessous.
      </p>

      <h2 id="driver-app">Application RS Driver</h2>
      <p>
        L&apos;application RS Driver est destinée aux chauffeurs-livreurs de RS Solutions. Elle recueille votre nom et
        votre numéro de cellulaire pour vous connecter; les photos, signatures, notes, montants en argent comptant et
        pleins d&apos;essence que vous inscrivez pour un travail; et, seulement pendant votre quart, la position de votre
        téléphone, même écran éteint. Le personnel de répartition et les autres
        chauffeurs peuvent voir où vous êtes. Les trajets sont supprimés après environ 30 jours. Nous ne
        vendons pas ces renseignements. Pour les consulter ou les faire supprimer, écrivez à{' '}
        <a href="mailto:dispatch@rssolutions.ca" style={{ textDecoration: 'underline' }}>dispatch@rssolutions.ca</a>.
      </p>

      <h2>Vos droits</h2>
      <p>
        En vertu de la LPRPDE, vous pouvez demander l&apos;accès à vos renseignements personnels ou leur rectification, et
        retirer votre consentement (sous réserve des limites légales ou contractuelles). Communiquez avec nous aux
        coordonnées ci-dessous.
      </p>

      <h2>Enfants</h2>
      <p>
        Notre boutique s&apos;adresse aux adultes. Nous ne recueillons pas sciemment de renseignements personnels auprès
        d&apos;une personne n&apos;ayant pas atteint l&apos;âge de la majorité dans sa province.
      </p>

      <h2>Modifications à la présente politique</h2>
      <p>Nous pouvons mettre à jour cette politique à l&apos;occasion; les changements importants seront affichés ici.</p>

      <h2>Nous joindre</h2>
      <p>
        Questions ou demandes relatives à la vie privée :{' '}
        <a href="mailto:Service@rssolutions.ca" style={{ textDecoration: 'underline' }}>Service@rssolutions.ca</a><br />
        Bargain Bay / RS Solutions, 1135 Squires Beach Rd, Pickering (Ontario) L1W 3T9.
      </p>
    </div>
  );
}
