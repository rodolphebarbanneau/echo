// A question in a draft belongs to its recipient. Keep that material in the
// original report for review, outside both automatic extraction paths.
const recipient =
  /\b(?:customers?|clients?|prospects?|interviewees?|candidates?|participants?|respondents?|leads?|interlocuteurs?|destinataires?|candidats?|utilisateurs?)\b/iu;
const draft =
  /^(?:draft(?:ed)?|sample|example|sample questions?|interview questions?|questionnaire|survey|email template|outreach|brouillon|exemple|trame|modèle|script|message à envoyer|questions? à poser)\b/iu;

export function isDraftContext(text: string) {
  const heading = text.replace(/\*\*/gu, "").trim();
  // Asking whether to send a draft is a real choice, distinct from its body.
  if (
    /^(?:(?:should|shall|can|may) (?:we|i)|would you like me to|faut-il|puis-je|dois-je|souhaitez-vous|voulez-vous|veux-tu|peux-tu|pouvez-vous)\b/iu.test(
      heading,
    )
  )
    return false;
  return (
    draft.test(heading) ||
    (recipient.test(heading) &&
      /(?:\b(?:ask|asked|asking|questions?|interview|message|email|mail|pitch|reply|demande[rz]?|poser|adresser|visait|destinée?s?)\b|:\s*$)/iu.test(
        heading,
      ))
  );
}

// Self-answered recap headings describe completed work rather than asking for input.
const rhetoricalRecap =
  /^(?:(?:what|how|where|when|who|which)\b[^?]*\b(?:did|have|had)\s+(?:i|we)\b|(?:what|how|where)\s+(?:i|we)\s+(?:changed|updated|fixed|built|added|removed|implemented|verified|tested|ran|checked|found|learned|shipped|did|made|created|refactored|modified|resolved|covered)\b)/iu;

// Require a choice or a request directed at the person operating Echo. In
// particular, interrogative words alone also start surveys and factual notes.
export function decisionQuestion(sentence: string) {
  if (!sentence.endsWith("?") || sentence.length > 520) return;
  const question =
    /(?:^|[,!:]\s+)((?:should|shall|would|do|can|which|what|how|when|who|where|could|is|are|may|faut-il|souhaitez-vous|voulez-vous|veux-tu|peux-tu|pouvez-vous|quel(?:le)?s?|puis-je|dois-je|préfères-tu|préférez-vous)\b[^?]{2,})\?$/iu.exec(
      sentence,
    );
  if (!question) return;
  const ask = question[1]! + "?";
  if (
    /^(?:should (?:be|have)|how (?:hard|could)|what (?:if|could go wrong)|who cares)\b/iu.test(
      ask,
    ) ||
    rhetoricalRecap.test(ask)
  )
    return;
  if (
    /^(?:should|shall|faut-il|souhaitez-vous|voulez-vous|veux-tu|peux-tu|pouvez-vous|puis-je|dois-je|préfères-tu)\b/iu.test(
      ask,
    ) ||
    /\b(?:we|you|your|i|should|shall|choisir|utiliser|retenir|adopter|préférez-vous|préfères-tu|voulez-vous|dois-je|devons-nous)\b/iu.test(
      ask,
    ) ||
    /^(?:which|quel|quelle)\s+[\p{L}\p{N}-]+\s*\?$/iu.test(ask)
  )
    return ask;
}

// Match the speaker and the unresolved decision together. Matching just
// “need ... confirm” classified prices conditional on a sale as requests.
export function explicitDecisionRequest(sentence: string) {
  if (
    /\b(?:tu préfères|vous préférez|préféreriez-vous|would you (?:rather|prefer)|do you prefer)\b/iu.test(
      sentence,
    ) &&
    /[?]|\b(?:or|ou)\b/iu.test(sentence)
  )
    return true;
  if (
    /(?:\b(?:waiting (?:on|for)|depends on|awaits?|awaiting|pending|requires?)\s+(?:your|a user.s|the user.s|a human.s|the owner.s)\s+(?:final |explicit )?(?:choice|decision|approval|confirmation|preference|input|go-ahead|sign-off)\b|\b(?:attend(?:ons)?|dépend de|en attente de)\s+(?:votre|ton|ta)\s+(?:décision|choix|préférence|accord|confirmation|validation)|(?:esperando|espera|necesit(?:o|amos)) (?:tu|su|vuestra) (?:decisión|elección|confirmación|preferencia|aprobación)|(?:wart\w* auf|benötig\w*) (?:deine|ihre|eure) (?:entscheidung|auswahl|bestätigung|freigabe)|^(?:¿(?:qué|cuál|debo|debemos|prefieres)|welche[rsn]? |soll(?:en)? (?:ich|wir) ).*\?$)/iu.test(
      sentence,
    )
  )
    return true;

  return (
    /^(?:choose|decide|select|decision (?:needed|required)|please confirm|waiting for (?:your|a user.s) (?:final |explicit )?(?:choice|decision|approval|confirmation|preference|input|go-ahead|sign-off))\b/iu.test(
      sentence,
    ) ||
    /\b(?:we|i) (?:still )?(?:need|require|await) (?:your|a) (?:final |explicit )?(?:decision|choice|confirmation|preference|approval)\b/iu.test(
      sentence,
    ) ||
    /\b(?:can.?t|cannot) (?:finish|proceed|continue) (?:until|unless) (?:you|someone|the user) (?:choos|pick|prefer|decid)/iu.test(
      sentence,
    ) ||
    /^(?:(?:il (?:nous )?)?(?:faut|reste à) (?:choisir|trancher|décider) entre|(?:nous avons|j['’]ai|on a) (?:encore )?besoin de (?:votre|ta|ton) (?:décision|choix|confirmation|accord)|(?:à vous de|à toi de|merci de) (?:choisir|préciser|confirmer))/iu.test(
      sentence,
    )
  );
}
