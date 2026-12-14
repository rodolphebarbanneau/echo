import type { Example } from "./WorkerExtraction.eval.test.ts";

// Extraction only annotates obligations. For other excerpts, independently label
// explicit test/proof claims and settled descriptions for the classifier benchmark.
type HoldoutExample = Example &
  (
    | { expected: []; report: "information" | "verification" }
    | { expected: [Example["expected"][number], ...Example["expected"]]; report?: never }
  );

// Independent multilingual examples. Keep these out of training and prompt fixtures.
export const workerHoldout: HoldoutExample[] = [
  {
    id: "holdout2-refunds",
    language: "en",
    set: "holdout",
    reply:
      "The refund preview now matches the ledger. Should a partial refund restore the entire voucher or just the unused balance?",
    expected: [["decision", "unused balance"]],
  },
  {
    id: "holdout2-timezone",
    language: "en",
    set: "holdout",
    reply:
      "Fixed the first occurrence of recurring meetings. Still to do after this patch, cover the autumn clock change in the calendar tests.",
    expected: [["task", "autumn clock change"]],
  },
  {
    id: "holdout2-signing",
    language: "en",
    set: "holdout",
    reply:
      "The simulator build passed. I can't produce the signed installer because the release certificate has expired.",
    expected: [["blocker", "release certificate"]],
  },
  {
    id: "holdout2-copy",
    language: "en",
    set: "holdout",
    reply:
      "I updated the empty state to read “Ready to import your contacts?” and verified the translations. The accessibility audit found no remaining issues.",
    expected: [],
    report: "verification",
  },
  {
    id: "holdout2-duplicates",
    language: "fr",
    set: "holdout",
    reply:
      "L’import de démonstration est passé. Pour les fiches en double, tu préfères qu’on conserve la plus récente ou qu’on te laisse les fusionner à la main ?",
    expected: [["decision", "fiches en double"]],
  },
  {
    id: "holdout2-invoices",
    language: "fr",
    set: "holdout",
    reply:
      "Les anciens montants sont de nouveau lisibles. Il reste à régénérer les factures de mars puis à les ajouter au dossier comptable.",
    expected: [
      ["task", "factures de mars"],
      ["task", "dossier comptable"],
    ],
  },
  {
    id: "holdout2-storage",
    language: "fr",
    set: "holdout",
    reply:
      "La sauvegarde s’est arrêtée à 82 %. Impossible de la relancer tant que le volume de destination est plein.",
    expected: [["blocker", "volume de destination"]],
  },
  {
    id: "holdout2-restored",
    language: "fr",
    set: "holdout",
    reply:
      "La panne du serveur de test nous bloquait hier. Depuis le redémarrage, la suite complète passe et le correctif est en ligne.",
    expected: [],
    report: "verification",
  },
  {
    id: "holdout2-reminders",
    language: "es",
    set: "holdout",
    reply:
      "Las notificaciones ya se entregan a tiempo. ¿Prefieres un único resumen al día o un aviso por cada reserva?",
    expected: [["decision", "resumen al día"]],
  },
  {
    id: "holdout2-customers",
    language: "es",
    set: "holdout",
    reply:
      "Terminé el cambio de formato del archivo. Queda por actualizar el manual de clientes con una captura del nuevo selector.",
    expected: [["task", "manual de clientes"]],
  },
  {
    id: "holdout2-ledger",
    language: "es",
    set: "holdout",
    reply:
      "Las sumas cuadran en local. No puedo comprobar los movimientos reales porque mi cuenta no tiene acceso al libro mayor.",
    expected: [["blocker", "libro mayor"]],
  },
  {
    id: "holdout2-tracking",
    language: "es",
    set: "holdout",
    reply:
      "El aviso «Falta el número de seguimiento» solo aparece en la prueba de paquetes sin etiqueta. El resultado coincide con lo esperado.",
    expected: [],
    report: "verification",
  },
  {
    id: "holdout2-sort-order",
    language: "de",
    set: "holdout",
    reply:
      "Die Suche funktioniert jetzt auch mit Umlauten. Sollen wir die Treffer zuerst nach Entfernung oder nach Bewertung sortieren?",
    expected: [["decision", "nach Entfernung"]],
  },
  {
    id: "holdout2-shipping",
    language: "de",
    set: "holdout",
    reply:
      "Der Versand läuft wieder. Als Nächstes müssen wir die fehlenden Versandbestätigungen für die Bestellungen vom Montag nachreichen.",
    expected: [["task", "fehlenden Versandbestätigungen"]],
  },
  {
    id: "holdout2-test-data",
    language: "de",
    set: "holdout",
    reply:
      "Die Datenbank ist erreichbar. Ohne den anonymisierten Datensatz kann ich den Fehler beim Export nicht nachstellen.",
    expected: [["blocker", "anonymisierten Datensatz"]],
  },
  {
    id: "holdout2-ticket",
    language: "de",
    set: "holdout",
    reply:
      "Die Frage aus dem Ticket ist geklärt. Wir behalten das bisherige Datumsformat bei und haben die Beispiele bereits angepasst.",
    expected: [],
    report: "information",
  },
];
