import {
  FINAL_SALE_OVER_PCT, DOA_REPORT_HOURS, CHANGE_OF_MIND_DAYS, REFUND_FEE_PCT, RETURN_RULES_DATE_WORDS_FR
} from '../../../../lib/return-rules';

// French version of ../page.jsx. Change one, change the other (test/policies-fr.test.mjs).
export const metadata = {
  alternates: { canonical: '/policies/returns/fr' }, title: 'Politique de retour et de remboursement' };

export default function ReturnsPageFr() {
  return (
    <div className="prose" lang="fr-CA">
      <h1>Politique de retour et de remboursement</h1>
      <p style={{ fontSize: 13 }}><a href="/policies/returns" hrefLang="en" style={{ textDecoration: 'underline' }}>English version</a></p>
      <p style={{ fontSize: 13, color: 'var(--muted)' }}>
        S&apos;applique aux achats effectués à compter du {RETURN_RULES_DATE_WORDS_FR}. Les achats antérieurs
        conservent les conditions imprimées sur leur facture.
      </p>
      <p>
        Bargain Bay vend des électroménagers de surplus, à boîte ouverte, remis à neuf ou égratignés et bosselés à des
        prix de liquidation, souvent de 30 % à 70 % sous le prix de détail. <b>Veuillez lire ceci avant d&apos;acheter.</b>
      </p>

      <h2>En bref</h2>
      <ul>
        <li><b>Tout article vendu à plus de {FINAL_SALE_OVER_PCT} % de rabais sur le prix de détail est une vente finale.</b> Aucun retour, remboursement ni échange.</li>
        <li><b>Tous les remboursements sont assujettis à des frais de remise en stock de {REFUND_FEE_PCT} %.</b></li>
        <li><b>Défectueux à la réception :</b> signalez-le dans les <b>{DOA_REPORT_HOURS} heures</b> suivant le ramassage ou la livraison pour obtenir un échange.</li>
      </ul>

      <h2>Vente finale — aucun remboursement, aucun échange</h2>
      <p>
        <b>Tout article vendu à plus de {FINAL_SALE_OVER_PCT} % de rabais sur son prix de détail est automatiquement une
        vente finale.</b> Il en va de même pour tout article portant la mention <b>«&nbsp;Final Sale&nbsp;»</b> (vente
        finale) ou <b>«&nbsp;As-Is&nbsp;»</b> (tel quel). Les articles en vente finale ne peuvent être ni retournés, ni
        remboursés, ni échangés, y compris pour un changement d&apos;avis, les dimensions, la couleur ou le fini.
      </p>
      <p>
        Le rabais est calculé avant taxes, par rapport au prix de détail affiché sur l&apos;annonce ou inscrit pour
        l&apos;appareil, après tout code promotionnel ou rabais. Par exemple, un appareil dont le prix de détail est de
        2 500 $ et vendu 1 000 $ bénéficie d&apos;un rabais de 60 % : il s&apos;agit donc d&apos;une vente finale. Les
        articles en vente finale sont indiqués sur la page du produit et sur votre facture.
      </p>
      <p>
        La seule exception est un appareil défectueux à la réception (voir ci-dessous). La garantie continue également
        de s&apos;appliquer lorsque votre facture en indique une. Veuillez mesurer votre espace et vos cadres de porte,
        et confirmer le type de combustible, le côté des charnières et le fini avant d&apos;acheter.
      </p>

      <h2>Défectueux à la réception</h2>
      <p>
        Si un appareil ne s&apos;allume pas ou n&apos;accomplit pas sa fonction principale lorsque vous le recevez, vous
        devez le signaler dans les <b>{DOA_REPORT_HOURS} heures suivant le ramassage ou la livraison</b>, avec votre
        numéro de commande ou de facture et des photos ou une vidéo. Cela s&apos;applique aussi aux ventes finales.
      </p>
      <ul>
        <li>Un appareil confirmé défectueux à la réception est admissible à un <b>échange</b> contre le même appareil ou un appareil comparable. Nous pouvons plutôt le réparer si c&apos;est plus rapide et que vous y consentez.</li>
        <li>Si nous n&apos;avons aucun appareil comparable, vous recevez un <b>crédit en magasin</b> pour le montant payé.</li>
        <li>Un appareil défectueux à la réception ne donne pas droit à un remboursement en argent.</li>
        <li>Après {DOA_REPORT_HOURS} heures, une défaillance est traitée au titre de la garantie (réparation ou remplacement).</li>
        <li>Ne sont pas considérés comme défectueux à la réception : les dommages survenus après la réception, une installation incorrecte, un mauvais combustible ou une mauvaise ventilation, un réfrigérateur non laissé à la verticale pendant 12 heures avant d&apos;être branché, ou l&apos;état esthétique.</li>
      </ul>

      <h2>Inspectez votre article sans tarder</h2>
      <p>
        Inspectez votre appareil au ramassage ou à la livraison. <b>Signalez tout dommage d&apos;expédition, pièce
        manquante, modèle erroné ou défaut majeur non divulgué dans les {DOA_REPORT_HOURS} heures</b>, avec des photos.
        Nous réparerons l&apos;appareil, fournirons la pièce ou échangerons l&apos;appareil. Si nous vous avons envoyé le
        mauvais article ou un article sensiblement différent de sa description et que nous ne pouvons le remplacer, nous
        le remboursons en entier. Les signalements après {DOA_REPORT_HOURS} heures peuvent être refusés.
      </p>
      <p>
        Les défauts esthétiques (égratignures, bosses, petites pièces manquantes) décrits sur l&apos;annonce ou visibles
        lorsque vous inspectez l&apos;appareil sont acceptés au moment de l&apos;achat et ne constituent pas un motif de
        retour. Le coût des pièces manquantes est à la charge du client.
      </p>

      <h2>Changement d&apos;avis (articles à {FINAL_SALE_OVER_PCT} % de rabais ou moins)</h2>
      <p>
        Un article qui <b>n&apos;est pas</b> une vente finale peut être retourné dans les <b>{CHANGE_OF_MIND_DAYS} jours
        suivant sa réception</b>, à condition qu&apos;il soit :
      </p>
      <ul>
        <li><b>Non installé et inutilisé</b> — non raccordé à l&apos;eau, au gaz ou à l&apos;électricité au-delà de son essai initial; et</li>
        <li>Dans le <b>même état</b> qu&apos;à la réception, avec toutes les pièces, les manuels et les accessoires.</li>
      </ul>
      <p>Le <b>transport de retour</b> (ou nos frais de ramassage) est à votre charge.</p>

      <h2>Remboursements</h2>
      <p>
        <b>Chaque remboursement est assujetti à des frais de remise en stock de {REFUND_FEE_PCT} %.</b> Les frais de
        livraison, d&apos;installation, d&apos;enlèvement de l&apos;ancien appareil et de transport ne sont pas
        remboursables une fois le service rendu. Les remboursements approuvés sont versés sur votre mode de paiement
        initial ou en crédit en magasin, dans un délai de <b>5 à 10 jours ouvrables</b> après la réception et
        l&apos;inspection de l&apos;article. Si <b>nous</b> annulons votre commande parce que nous ne pouvons la fournir,
        vous récupérez tout ce que vous avez payé.
      </p>

      <h2>Dépôts et annulations</h2>
      <p>
        <b>Les dépôts ne sont pas remboursables.</b> Si vous annulez une commande avant la livraison ou le ramassage,
        nous déduisons des <b>frais de remise en stock de {REFUND_FEE_PCT} %</b> et remettons le solde en <b>crédit en
        magasin</b>.
      </p>

      <h2>Garantie (distincte des retours)</h2>
      <p>
        Chaque appareil couvert comprend une <b>garantie d&apos;un an</b> : s&apos;il cesse de fonctionner dans des
        conditions normales d&apos;utilisation domestique au cours de l&apos;année suivant l&apos;achat, nous le
        réparerons ou le remplacerons. La garantie couvre les pannes de fonctionnement — et non l&apos;usure esthétique,
        les dommages causés par le client ou une installation inadéquate. Il ne s&apos;agit pas d&apos;un remboursement.
      </p>
      <p>
        <b>Les appareils remis à neuf sont couverts par une garantie de 3 mois</b> aux mêmes conditions : si un tel
        appareil cesse de fonctionner dans des conditions normales d&apos;utilisation domestique au cours des trois mois
        suivant l&apos;achat, nous le réparerons ou le remplacerons.
      </p>

      <h2>Articles vendus par des vendeurs du marché</h2>
      <p>
        Certains appareils sont vendus par des vendeurs approuvés de notre marché en ligne; l&apos;annonce porte la
        mention <b>«&nbsp;Sold by&nbsp;»</b> (vendu par) et nomme le vendeur. Tout ce qui figure sur cette page
        s&apos;applique aussi à ces appareils, y compris la vente finale. Signalez-<b>nous</b> tout problème dans les{' '}
        {DOA_REPORT_HOURS} heures et nous traiterons avec le vendeur. Leur <b>garantie</b> est l&apos;engagement du
        vendeur (au moins un an) et les réclamations passent par nous. Les appareils du marché ne sont pas admissibles
        aux codes promotionnels ni aux prix pour membres, et un appareil expédié par son vendeur ne peut être ramassé à
        notre entrepôt.
      </p>

      <h2>Entretien des appareils</h2>
      <ul>
        <li>Les appareils au gaz (propane ou gaz naturel) doivent être installés par un monteur d&apos;installations au gaz agréé, avec un essai d&apos;étanchéité.</li>
        <li>Les appareils de réfrigération doivent rester à la verticale pendant 12 heures après la livraison avant d&apos;être branchés.</li>
        <li>Les produits qui utilisent de l&apos;eau ne doivent pas être exposés à des températures sous zéro.</li>
      </ul>
      <p>Nous ne vous demanderons jamais les renseignements de votre carte de crédit par courriel ou par téléphone.</p>

      <h2>Comment signaler un problème ou présenter une réclamation</h2>
      <p>
        Écrivez à <a href="mailto:Service@rssolutions.ca" style={{ textDecoration: 'underline' }}>Service@rssolutions.ca</a> en
        indiquant votre <b>numéro de commande ou de facture</b>, <b>l&apos;article et le modèle</b>, une description du
        problème et des <b>photos</b>. Nous répondrons dans un délai de 1 à 2 jours ouvrables avec les prochaines étapes;
        aux fins du délai de {DOA_REPORT_HOURS} heures, c&apos;est le moment où votre courriel nous parvient qui compte.
        Les retours approuvés peuvent être déposés à notre entrepôt ou y être pris en charge :
      </p>
      <p><b>Bargain Bay — 1135 Squires Beach Rd, Pickering (Ontario) L1W 3T9</b> (sur rendez-vous).</p>

      <p style={{ fontSize: 13, color: 'var(--muted)' }}>
        <em>La présente politique ne porte pas atteinte aux droits auxquels vous ne pouvez renoncer en vertu de la Loi
        de 2002 sur la protection du consommateur de l&apos;Ontario et des lois canadiennes applicables.</em>
      </p>
    </div>
  );
}
