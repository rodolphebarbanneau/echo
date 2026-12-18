// Shared audience, document-context and decision-question rules used by both
// deterministic prose parsing and delayed local analysis.
import { contrastiveClause, isNegatedAccess } from "@echo/contracts";

export { accessDependency, contrastiveClause } from "@echo/contracts";

export function stripInlineQuotes(text: string): string {
  return text
    .replace(/“[^”]*”/gu, " ")
    .replace(/«[^»]*»/gu, " ")
    .replace(/"[^"]*"/gu, " ")
    .replace(/`[^`]*`/gu, " ");
}

const ownerReturnLabel =
  /^(?:for (?:you|the owner|the user|your (?:review|decision|input|approval))|pour (?:toi|vous|le propriétaire|validation)|(?:your|owner) (?:decision|input|approval)|(?:ta|votre) décision|(?:questions?|decisions?) (?:for|to) (?:you|the owner)|(?:questions?|décisions?) pour (?:toi|vous)|(?:decision|action|input|approval) (?:needed|required)|décision (?:attendue|requise)|à valider|before (?:i )?(?:send|sending|publish|publishing)|avant (?:d['’])?(?:envoyer|envoi|de publier)|para (?:ti|usted)|tu decisión|für (?:dich|sie)|deine entscheidung)$/iu;

const ownerReturnPrefixPattern =
  /^(?:\*\*)?(?:for (?:you|the owner|the user|your (?:review|decision|input|approval))|pour (?:toi|vous|le propriétaire|validation)|(?:your|owner) (?:decision|input|approval)|(?:ta|votre) décision|(?:questions?|decisions?) (?:for|to) (?:you|the owner)|(?:questions?|décisions?) pour (?:toi|vous)|(?:decision|action|input|approval) (?:needed|required)|décision (?:attendue|requise)|à valider|before (?:i )?(?:send|sending|publish|publishing)|avant (?:d['’])?(?:envoyer|envoi|de publier)|para (?:ti|usted)|tu decisión|für (?:dich|sie)|deine entscheidung)(?:\*\*)?\s*:\s*/iu;

export function isOwnerReturnHeading(heading: string): boolean {
  return ownerReturnLabel.test(heading.replace(/\*\*/gu, "").replace(/:\s*$/u, "").trim());
}

export function matchOwnerReturnPrefix(line: string): string | null {
  const match = ownerReturnPrefixPattern.exec(line);
  return match ? match[0] : null;
}

const directOwnerAsk =
  /^(?:(?:should|shall|can|may) (?:we|i)|would you like me to|do you want me to|faut-il|puis-je|dois-je|souhaitez-vous|voulez-vous|veux-tu|peux-tu|pouvez-vous)(?![\p{L}\p{N}])/iu;

const operationalStart =
  /^(?:add|added|deploy|deployed|test|tested|implement|implemented|fix|fixed|investigate|investigated|run|ran|verify|verified|update|updated|remove|removed|check|checked|review|reviewed|migrate|migrated|archive|archived|restore|restored|publish|published|blocked|blocker|waiting|requires?|ajouter|vérifier|corriger|déployer|examiner|mettre à jour|publier|bloqué[es]?)(?![\p{L}\p{N}])/iu;

// A question in a draft belongs to its recipient. Keep that material in the
// original report for review, outside both automatic extraction paths.
const recipient =
  /(?<![\p{L}\p{N}])(?:customers?|clients?|prospects?|interviewees?|candidates?|participants?|respondents?|leads?|readers?|end[- ]?users?|visitors?|attendees?|guests?|recipients?|audience|interlocuteurs?|destinataires?|candidats?|utilisateurs?|lecteurs?|lectrices?|visiteurs?|public)(?![\p{L}\p{N}])/iu;

const draft =
  /^(?:(?:here (?:is|are)|below (?:is|are)|following (?:is|are)|voici|ci-dessous)\s+(?:(?:the|a|an|some|our|le|la|les|un|une|des|nos)\s+)?)?(?:draft(?:ed)?|sample(?:\s+(?:questions?|instructions?|copy|text|email|message|reply|response|guide|survey|questionnaire|script|prompts?))?|examples?|interview(?:\s+(?:questions?|guide|script|prompts?|notes?))?|questionnaire|survey|poll|(?:feedback|intake|registration|contact|survey|sample|draft)\s+form|(?:email|message|reply|outreach|newsletter|onboarding|support|marketing)\s+(?:template|draft|copy|script|text)|template|outreach|script|(?:reader|user|customer|client|onboarding|participant|candidate|interviewee)\s+(?:instructions?|guide|copy|questions?|prompts?|checklist|faq)|(?:document|guide|article|page|email|message|landing page|ui)\s+(?:text|excerpt|copy|draft|body)|excerpt|(?:proposed|suggested)\s+(?:copy|text|wording|message|email|reply|questions?)|brouillon|exemples?|trame|mod[èe]le|message à envoyer|mail à envoyer|courriel à envoyer|réponse à envoyer|questions?\s+(?:à poser|d['’]entretien|d['’]enquête|de sondage|pour\s+(?:le|la|les|un|une|des)(?![\p{L}\p{N}]))|(?:guide|grille|trame|script)\s+d['’]entretien|sondage|enquête|(?:consignes?|instructions?)\s+(?:(?:pour\s+(?:le|la|les|un|une)\s+)?(?:lecteurs?|lectrices?|clients?|utilisateurs?|participants?|candidats?|destinataires?)|de lecture)|(?:extrait|texte|copie|contenu)\s+(?:du (?:document|guide|message|courriel|mail|site)|de la page|d['’]accueil|proposé|suggéré|pour\s+(?:le|la|les)\s+(?:lecteurs?|clients?|utilisateurs?))|extrait(?:\s*:|$)|(?:courriel|mail|message)\s+type|borrador|ejemplo|plantilla|encuesta|cuestionario|entwurf|beispiel|vorlage|umfrage|fragebogen|interviewfragen)(?![\p{L}\p{N}])/iu;

const navigationGuide =
  /^(?:(?:here (?:is|are)|below (?:is|are)|following (?:is|are)|voici|ci-dessous)\s+(?:(?:the|a|an|some|our|le|la|les|un|une|des|nos)\s+)?)?(?:navigation\s+(?:guide|path|steps?|flow|walkthrough|instructions?|controls?)|(?:ui|interface|screen|menu)\s+(?:guide|walkthrough|navigation|instructions?|controls?|labels?|steps?)|(?:button|control|menu)\s+labels?|(?:user\s+|guided\s+)?walkthrough|click\s+path|how\s+to\s+navigate|where\s+to\s+click|parcours\s+(?:de\s+navigation|utilisateur|dans\s+l['’]interface|guidé)|guide\s+(?:de\s+navigation|d['’]utilisation|utilisateur|de\s+l['’]interface)|(?:étapes?|instructions?|consignes?|chemin)\s+(?:de\s+navigation|de\s+l['’]interface|d['’]interface|ui)|(?:libellés?|boutons?|contrôles?)\s+(?:des?\s+boutons?|de\s+l['’]interface))(?:\s+(?:(?:for|to|in|on|pour|de|du|des|dans|sur)\s+|d['’])[^.?!:]{1,60})?(?:\s*\([^)]*\))?\s*:?$/iu;

const uiControlLabel =
  /^(?:(?:select|deselect|unselect|check|uncheck|clear|toggle|expand|collapse|show|hide)\s+(?:all|none)(?:\s+[^.?!:]{1,40})?|(?:s[ée]lectionner|d[ée]s[ée]lectionner|choisir|cocher|d[ée]cocher|effacer)\s+(?:tous|toutes|tout|aucun)(?:\s+[^.?!:]{1,40})?|tout\s+(?:s[ée]lectionner|d[ée]s[ée]lectionner|choisir|cocher|d[ée]cocher|effacer)|(?:review|restart|resume|retry|stop|pause|open|view|show|hide|filter|dismiss|clear|select|examiner|red[ée]marrer|reprendre|relancer|arr[êe]ter|ouvrir|afficher|masquer|filtrer|ignorer)\s+[^.?!:()]{1,48}\(\d+\))$/iu;

const authoredDraftIntroducer =
  /^(?:(?:i|we)\s+(?:have\s+)?(?:drafted|wrote|prepared|created|outlined|added|included)|(?:j['’]ai|nous avons)\s+(?:rédigé|préparé|écrit|créé|ajouté))\s+(?:(?:the|a|an|some|our|le|la|les|un|une|des|nos)\s+)?(?:draft|sample|example|interview|questionnaire|survey|email|message|reply|outreach|template|reader|customer|client|onboarding|document|guide|page|copy|text|brouillon|exemple|trame|mod[èe]le|questions?|consignes?|instructions?|sondage|enquête|courriel|extrait)(?![\p{L}\p{N}]).*:\s*$/iu;

function isOperationalOrOwnerHeading(heading: string): boolean {
  return (
    directOwnerAsk.test(heading) ||
    operationalStart.test(heading) ||
    isOwnerReturnHeading(heading) ||
    !!matchOwnerReturnPrefix(heading)
  );
}

export function isUiControlLabel(text: string): boolean {
  const cleaned = text
    .replace(/\*\*/gu, "")
    .replace(/^["“«\x60](.+)["”»\x60]$/u, "$1")
    .trim();
  return cleaned.length <= 80 && !/[.?!:]$/u.test(cleaned) && uiControlLabel.test(cleaned);
}

export function isNavigationContext(text: string): boolean {
  const heading = text.replace(/\*\*/gu, "").trim();
  return !isOperationalOrOwnerHeading(heading) && navigationGuide.test(heading);
}

export function isDraftContext(text: string) {
  const heading = text.replace(/\*\*/gu, "").trim();
  // A work item can mention a draft or audience without introducing copy.
  if (
    /^(?:(?:script|template|example|sample|survey|questionnaire|draft)\s+(?:pr|pull request|build|failed|migration|deployment|server|release|is blocked|requires (?:your )?approval)|(?:public|client|customer)\s+(?:api|release|migration|build|deployment)|(?:utilisateurs|clients|customers)\s*:)/iu.test(
      heading,
    )
  )
    return false;
  // Asking whether to send a draft is a real choice, distinct from its body.
  if (isOperationalOrOwnerHeading(heading)) return false;
  return (
    draft.test(heading) ||
    navigationGuide.test(heading) ||
    authoredDraftIntroducer.test(heading) ||
    (recipient.test(heading) &&
      /(?:(?<![\p{L}\p{N}])(?:ask|asked|asking|questions?|interview|message|email|mail|pitch|reply|instructions?|guidance|survey|questionnaire|demande[rz]?|poser|adresser|visait|destinée?s?|consignes?|entretien|courriel|envoyer|à envoyer)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:guide|copy|text)\s+(?:for|to|pour)(?![\p{L}\p{N}])|:\s*$)/iu.test(
        heading,
      ))
  );
}

const explicitFictionalArtifact =
  /(?<![\p{L}\p{N}])(?:maquettes?|mock-?ups?|wireframes?|grilles?\s+d['’]évaluation|tableaux?\s+d['’]évaluation|bar[èe]mes?|(?:scoring|evaluation)\s+(?:grid|table|rubric|matrix)|rubrics?|(?:simulated|fictional|hypothetical|synthetic|mock|demo|example|sample|test)\s+(?:scenarios?|cases?|situations?)|(?:scénarios?|cas|situations?)\s+(?:simul[ée]e?s?|ficti(?:f|ve)s?|hypoth[ée]tiques?|synth[ée]tiques?|d['’]exemple|de\s+test)|(?:simulation|simulated|synthetic|mock|dry[- ]?run)\s+(?:results?|outputs?|outcomes?|summary|summaries|notes?|findings?|steps?|examples?|run|log)|(?:résultats?|sorties?|bilans?|résumés?|exemples?|étapes?)\s+(?:de\s+(?:la\s+)?|d['’]une\s+)?simulation|expected\s+(?:test\s+)?(?:results?|outputs?|outcomes?|behavio(?:u)?rs?|responses?|answers?|classifications?)|expected\s+test\s+(?:steps?|checks?|actions?|items?|flow|cases?)|test\s+expectations?|(?:résultats?|comportements?|sorties?|réponses?|classifications?)\s+attendue?s?(?:\s+(?:du|des|de)\s+(?:tests?|la\s+simulation|l['’]exercice|l['’]essai))?|étapes?\s+attendue?s?\s+(?:du|des|de)\s+(?:tests?|la\s+simulation)|attendus?\s+(?:du|des)\s+tests?)(?![\p{L}\p{N}])/iu;

const fictionalQualifier =
  /(?<![\p{L}\p{N}])(?:fictional|ficti(?:f|ve)s?|simulated|simul[ée]e?s?|hypothetical|hypoth[ée]tiques?|synthetic|synth[ée]tiques?|factices?|mock|dummy)(?![\p{L}\p{N}])/iu;

const artifactSubject =
  /(?<![\p{L}\p{N}])(?:evaluation|évaluation|prototype|scenarios?|scénarios?|situations?|cases?|cas|booking|réservation|table|tableau|grid|grille|matrix|matrice|score|scoring|notation|simulation|examples?|exemples?|sample|demo|démo|exercise|exercice|walkthrough|parcours|rubric|bar[èe]me)(?![\p{L}\p{N}])/iu;

export function isSimulatedOrRubricContext(
  text: string,
  isHeading: boolean,
  fullLine = text,
): boolean {
  if (!isHeading) return false;
  const heading = text.replace(/\*\*/gu, "").trim();
  const full = fullLine === text ? heading : fullLine.replace(/\*\*/gu, "").trim();
  if (
    isOperationalOrOwnerHeading(heading) ||
    /(?<![\p{L}\p{N}])(?:failed|failing|is blocked|are blocked|est bloqu[ée]e?|sont bloqu[ée]e?s?|a échoué|ont échoué)(?![\p{L}\p{N}])/iu.test(
      full,
    )
  )
    return false;
  return (
    explicitFictionalArtifact.test(heading) ||
    (fictionalQualifier.test(heading) && artifactSubject.test(heading))
  );
}

const nonOperationalHeaderCell =
  /(?<![\p{L}\p{N}])(?:scénarios?\s+(?:simul[ée]e?s?|ficti(?:f|ve)s?|d['’]exemple|de\s+test)|(?:simulated|fictional|hypothetical|synthetic|mock|sample|example|test)\s+(?:scenarios?|cases?|situations?|questions?|prompts?|inputs?)|cas\s+(?:simul[ée]e?s?|ficti(?:f|ve)s?|de\s+test)|questions?\s+(?:posée?s?|type|d['’]entretien|pour\s+(?:le|la|les))|maquettes?|mock-?ups?|bar[èe]mes?|rubrics?)(?![\p{L}\p{N}])/iu;

const scenarioHeaderCell =
  /^(?:scénario|scenario|cas|case|situation|exemple|example|sample|input|entrée|prompt|question)(?![\p{L}\p{N}])/iu;

const rubricScoreHeaderCell =
  /(?<![\p{L}\p{N}])(?:simul[ée]e?s?|simulated|ficti(?:f|ve)s?|fictional|hypoth[ée]tiques?|hypothetical|synth[ée]tiques?|synthetic|score|lisibilité|readability|clarity|clarté|rating|bar[èe]me|rubric|crit[èe]re|criteria)(?![\p{L}\p{N}])/iu;

const testCaseHeaderCell = /^(?:test cases?|cas de test)$/iu;
const expectationHeaderCell = /(?<![\p{L}\p{N}])(?:expected|attendue?s?)(?![\p{L}\p{N}])/iu;
const timeUnit =
  /(?<![\p{L}\p{N}])(?:eta|dates?|times?|deadlines?|heures?|échéances?|délais?|horaires?)(?![\p{L}\p{N}])/iu;
const expectedAnswer =
  /^(?:expected|attendue?s?)$|(?<![\p{L}\p{N}])(?:answers?|results?|outputs?|outcomes?|responses?|behaviou?rs?|classifications?|verdicts?|réponses?|résultats?|comportements?)(?![\p{L}\p{N}])/iu;
const noteHeaderCell = /(?<![\p{L}\p{N}])note(?![\p{L}\p{N}])/iu;
const gradingScale = /(?:\/|\bsur|\d\s*(?:-|–|à|to))\s*\d/iu;

export const statusHeaderCell = /(?<![\p{L}\p{N}])(?:status|state|statut|état)(?![\p{L}\p{N}])/iu;
export const blockerHeaderColumn = /^(?:blockers?|blocages?|obstacles?|blocking(?: issues?)?)$/iu;
export const taskHeaderColumn =
  /^(?:actions?(?: attendue?s?)?|expected actions?|tasks?|next steps?|to[- ]?do|tâches?|à faire|prochaines? étapes?)$/iu;
export const decisionHeaderColumn = /^(?:expected decisions?|d[ée]cisions?(?: attendue?s?)?)$/iu;

export function isForecastHeader(cell: string) {
  // In an operational table forecasts qualify their own column. Keep
  // current statuses, expected work and test answers distinct from them.
  return (
    timeUnit.test(cell) ||
    (expectationHeaderCell.test(cell) &&
      !statusHeaderCell.test(cell) &&
      !taskHeaderColumn.test(cell) &&
      !decisionHeaderColumn.test(cell) &&
      !expectedAnswer.test(cell))
  );
}

export function isNonOperationalTableHeader(headers: readonly string[]): boolean {
  const cleaned = headers.map((cell) => cell.replace(/\*\*/gu, "").trim()).filter(Boolean);
  if (!cleaned.length) return false;
  const operational = cleaned.some(
    (cell) => statusHeaderCell.test(cell) || blockerHeaderColumn.test(cell),
  );
  // Test runs can carry a current status and date. Explicit simulations,
  // expected answers and scoring columns still identify example material.
  if (
    cleaned.some(
      (cell) =>
        nonOperationalHeaderCell.test(cell) && !(operational && testCaseHeaderCell.test(cell)),
    )
  )
    return true;
  if (!cleaned.some((cell) => scenarioHeaderCell.test(cell) || testCaseHeaderCell.test(cell)))
    return false;
  // Only the same cell's meaning can qualify "expected". A Date column
  // beside Expected answer cannot hide a rubric.
  const workColumn = (cell: string) =>
    taskHeaderColumn.test(cell) || decisionHeaderColumn.test(cell);
  const scheduledWork = operational || cleaned.some(workColumn);
  return cleaned.some(
    (cell) =>
      rubricScoreHeaderCell.test(cell) ||
      (expectationHeaderCell.test(cell) &&
        (expectedAnswer.test(cell) ||
          !(workColumn(cell) || (scheduledWork && isForecastHeader(cell))))) ||
      (noteHeaderCell.test(cell) && (!operational || gradingScale.test(cell))),
  );
}

export function isOptionalContext(text: string, isHeading: boolean): boolean {
  const heading = text.replace(/\*\*/gu, "").trim();
  if (isHeading) {
    return /^(?:optional(?:\s+(?:follow[- ]?ups?|next steps?|improvements?|ideas?|extras?|work|items?))?|possible\s+(?:follow[- ]?ups?|next steps?|improvements?)|nice[- ]to[- ]haves?|suggestions?|ideas?|optionnel(?:le)?s?|suivis?\s+optionnels?|étapes?\s+optionnelles?|pistes?\s+(?:optionnelles?|d['’]amélioration)|idées?)\s*:?$/iu.test(
      heading,
    );
  }
  return /^(?:optional(?:ly)?|as an optional (?:step|follow[- ]?up)|optionnel(?:lement)?|en option)\s*:/iu.test(
    heading,
  );
}

const optionalOffer =
  /(?:^(?:optional(?:ly)?|if you(?:'d| would)? (?:like|want|prefer|wish)|as an optional (?:step|follow[- ]?up)|for an optional follow[- ]?up|feel free to|let me know if|optionnel(?:lement)?|en option|si (?:vous le souhaitez|tu le souhaites|vous voulez|tu veux)|n['’]hésitez? pas|dis-moi si|dites-moi si|fais-moi savoir si|faites-moi savoir si)(?![\p{L}\p{N}])|(?:^|[,!:]\s+)(?:would you (?:also )?like(?: me)? to|do you (?:also )?want(?: me)? to|want me to|can i also|should i also|is there|do you need|souhaitez-vous|voulez-vous|veux-tu|puis-je|avez-vous besoin|as-tu besoin|y a-t-il)(?![\p{L}\p{N}])[^?]*(?<![\p{L}\p{N}])(?:anything else|something else|anything further|any other (?:changes?|updates?|edits?|questions?|tasks?|help|requests?)|help (?:you )?with anything|autre chose|d['’]autres? (?:modifications?|changements?|ajustements?|questions?|tâches?|points?|besoins?)|algo más|noch etwas)(?![\p{L}\p{N}])[^?]*\?$|^(?:would you (?:also )?like(?: me)? to|do you (?:also )?want(?: me)? to|want me to|can i also|souhaitez-vous que j['’e]|voulez-vous que j['’e]|veux-tu que j['’e]|puis-je aussi)(?![\p{L}\p{N}])[^?]*(?<![\p{L}\p{N}])(?:also|too|as well|additionally|aussi|également|en plus)(?![\p{L}\p{N}])[^?]*\?$)/iu;

export function isOptionalOffer(sentence: string): boolean {
  return optionalOffer.test(stripInlineQuotes(sentence).trim());
}

const deliveryAction =
  /(?<![\p{L}\p{N}])(?:send|share|publish|deploy|release|merge|delete|remove|drop|submit|mail|email|post|book|reserve|pay|purchase|order|approve|confirm|apply|execute|run|envoi\w*|envoy\w*|partag\w*|publi\w*|déploi\w*|déploy\w*|fusionn\w*|supprim\w*|soumett\w*|réserv\w*|pay\w*|command\w*|valid\w*|confirm\w*|appliqu\w*|exécut\w*|lanc\w*)(?![\p{L}\p{N}])/iu;

export function isPostCompletionOffer(sentence: string): boolean {
  const unquoted = stripInlineQuotes(sentence).trim();
  if (!unquoted.endsWith("?") || isOptionalOffer(sentence)) return false;
  if (/(?<![\p{L}\p{N}])(?:or|ou)(?![\p{L}\p{N}])/iu.test(unquoted)) return false;
  if (deliveryAction.test(unquoted)) return false;
  return /^(?:would you like me to|do you want me to|want me to|souhaitez-vous que j['’e]|voulez-vous que j['’e]|veux-tu que j['’e])(?![\p{L}\p{N}])/iu.test(
    unquoted,
  );
}

const addressedToRecipient =
  /(?<![\p{L}\p{N}])(?:send|share|mail|email|forward|deliver)\s+(?:it\s+|this\s+|that\s+)?(?:to\s+)?you(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:share|review)\s+[^?]*(?<![\p{L}\p{N}])with\s+you(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:vous|te|t['’])\s*(?:l['’])?(?:envoyer|transmettre|partager)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:envoyer|transmettre|partager)\s+[^?]*(?<![\p{L}\p{N}])(?:à\s+vous|à\s+toi)(?![\p{L}\p{N}])/iu;

const workerChoiceQuestion =
  /^(?:(?:which|what)\b[^?]*\bshould (?:we|i) (?:use|choose|deploy|publish|send|release|export|keep|pick|run)\b|quel(?:le)?s?\b[^?]*\b(?:dois-je|devons-nous|faut-il)\s+(?:utiliser|choisir|retenir|déployer|publier|envoyer|appliquer|exporter|garder)\b)/iu;

const preferenceChoiceQuestion =
  /^(?:(?:which|what)\b[^?]*(?:\b(?:format|export|region|account|environment|version|method|target|channel|model)\b[^?]*\bdo you prefer\b|\bdo you prefer\b[^?]*\bor\b)|quel(?:le)?s?\b[^?]*(?:\b(?:préférez-vous|préfères-tu|souhaitez-vous|voulez-vous|veux-tu)\b[^?]*\bou\b|\b(?:format|export|région|compte|environnement|version|méthode|stratégie|canal|modèle|cible|hébergeur|licence|domaine|devise|langue)\b[^?]*\b(?:préférez-vous|préfères-tu|souhaitez-vous|voulez-vous|veux-tu|utiliser|choisir|retenir)\b))/iu;

export function isOwnerReturnQuestion(sentence: string, allowPreference = true): boolean {
  const unquoted = stripInlineQuotes(sentence).trim();
  if (!unquoted.endsWith("?") || isOptionalOffer(sentence)) return false;
  if (addressedToRecipient.test(unquoted)) return false;
  if (
    workerChoiceQuestion.test(unquoted) ||
    (allowPreference && preferenceChoiceQuestion.test(unquoted))
  )
    return true;
  const workerAsk =
    /^(?:(?:should|shall|can|may)\s+i|should\s+we|do\s+you\s+want\s+me\s+to|would\s+you\s+like\s+me\s+to|want\s+me\s+to|faut-il|dois-je|puis-je|veux-tu\s+que\s+j['’e]|voulez-vous\s+que\s+j['’e]|souhaitez-vous\s+que\s+j['’e])(?![\p{L}\p{N}])/iu.test(
      unquoted,
    );
  if (!workerAsk) return false;
  const action =
    /(?<![\p{L}\p{N}])(?:send|share|publish|mail|email|deliver|submit|post|finalize|keep|use|save|export|attach|forward|dispatch|revise|edit|update|rewrite|shorten|expand|translate|envoi\w*|envoy\w*|partag\w*|publi\w*|transmett\w*|soumett\w*|finalis\w*|gard\w*|utilis\w*|enregistr\w*|export\w*|joind\w*|modifi\w*|révis\w*|corrig\w*|raccourc\w*|tradui\w*)(?![\p{L}\p{N}])/iu.test(
      unquoted,
    );
  const deliverable =
    /(?<![\p{L}\p{N}])(?:draft|email|mail|message|guide|document|doc|report|questionnaire|survey|interview|questions?|instructions?|template|copy|text|reply|outreach|proposal|agenda|summary|review|brouillon|courriel|rapport|sondage|entretien|consignes?|trame|mod[èe]le|texte|réponse|proposition|programme|résumé|relecture|customer|client|prospect|recipient|reader|team|candidat|lecteur|destinataire|this|it|that|cela|ça)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])l['’](?:envoyer|envoi|publier|partager|utiliser|garder)(?![\p{L}\p{N}])/iu.test(
      unquoted,
    );
  return action && deliverable;
}

const reportedCopy =
  /^(?:the |this |that |our |a )?(?:docs?|documentation|guide|manual|handbook|readme|article|page|screen|modal|dialog|banner|tooltip|notice|message|email|draft|copy|text|template|form|survey|questionnaire|instructions?|checklist|policy|section|paragraph|example|sample)\s+(?:states?|says?|reads?|explains?|describes?|notes?|mentions?|tells?|asks?|prompts?|shows?|displays?|warns?|indicates?)(?![\p{L}\p{N}])|^(?:le |la |les |l['’]|ce |cette |un |une )?(?:guide|manuel|document|page|écran|fenêtre|bandeau|message|courriel|mail|brouillon|texte|modèle|formulaire|sondage|questionnaire|consignes?|instructions?|section|paragraphe|exemple)\s+(?:(?:indique|précise|explique|mentionne|affiche|demande|rappelle|signale|stipule)(?:nt)?|décrit|décrivent|dit|disent)(?![\p{L}\p{N}])/iu;

const reportedTestOutput =
  /^(?:the |this |that |these |those |our |a )?(?:tests?|simulations?|benchmarks?|classifiers?|parsers?|fixtures?|suites?)\s+(?:have\s+)?(?:classified|marked|flagged|labeled|labelled|tagged|counted|simulated|extracted)(?![\p{L}\p{N}])|^(?:(?:(?:le |ce |notre |un )?(?:test|classifieur|analyseur|scénario)|(?:la |cette |notre |une )?simulation)\s+a|(?:les |ces |nos |des )?(?:tests|simulations|classifieurs|analyseurs|scénarios)\s+ont)\s+(?:classé|marqué|étiqueté|compté|simulé|extrait)(?![\p{L}\p{N}])/iu;

export function isReportedCopy(sentence: string): boolean {
  const trimmed = sentence.trim();
  return reportedCopy.test(trimmed) || reportedTestOutput.test(trimmed);
}

const negatedBlocker =
  /(?:(?<![\p{L}\p{N}])(?:no (?:real |actual |known |remaining |current |active |further |more |other )?blockers?|no (?:real |actual |remaining |other )?blocking(?![\p{L}\p{N}])|not(?: currently)? blocked|no longer blocked|nothing(?: is)? blocked|without blockers?|zero blockers?|unblocked|blockers?\s*:\s*(?:none|0|n\/a)|blocked\s*:\s*no)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:aucun(?:e)?\s+(?:autre\s+)?(?:blocage|obstacle|point\s+bloquant|élément\s+bloqué)|pas\s+(?:de\s+blocage|bloqué[es]?)|non\s+bloqué[es]?|n['’](?:est|sommes|sont)\s+(?:plus\s+|pas\s+)?bloqué[es]?|plus\s+bloqué[es]?|sans\s+blocage|débloqué[es]?|blocages?\s*:\s*(?:aucun|néant|0|ras))(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:sin\s+bloqueos?|no\s+(?:está|estamos)\s+bloquead[oa]s?|ningún\s+bloqueo)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:keine?\s+(?:blocker|blockade)|nicht\s+(?:mehr\s+)?blockiert)(?![\p{L}\p{N}]))/iu;

// Preserve the conditional clause in the quoted task. A plan is never an
// approval. The coordinator must check the condition before delegating work.
export const taskVerb =
  /^(?:add|deploy|test|implement|fix|investigate|run|verify|update|remove|check|review|migrate|archive|back up|restore|publish|ajouter|vérifier|corriger|déployer|examiner|archiver|sauvegarder|restaurer|publier|añadir|corregir|verificar|actualizar|implementar|überprüfen|aktualisieren|beheben|ergänzen)\b/iu;

export function isNegatedBlocker(sentence: string): boolean {
  const unquoted = stripInlineQuotes(sentence).trim();
  if (contrastiveClause.test(unquoted)) return false;
  // This guard also applies to an explicit Blocker cell. Never mask a
  // positive status or another dependency elsewhere in the row.
  return negatedBlocker.test(unquoted) || isNegatedAccess(unquoted);
}

const completionStatement =
  /(?:(?<![\p{L}\p{N}])(?:(?:all |the )?(?:work|task|guide|draft|document|report|changes?|updates?|implementation|migration|patch|fix)\s+(?:is|are)\s+(?:done|complete|completed|finished|ready)|(?:i |we )?(?:have )?(?:finished|completed|finalized)|(?:everything|all)\s+(?:is\s+)?(?:done|complete|completed|finished|ready)|(?:tests?|checks?|build|suite)\s+(?:passed|succeeded|are green))(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:(?:tout|le travail|le guide|le brouillon|le document|le rapport|la tâche|les modifications?)\s+(?:est|sont)\s+(?:terminé[es]?|fini[es]?|prêt[es]?|complet[es]?)|(?:j['’]ai|nous avons)\s+(?:terminé|fini|complété|finalisé)|les tests passent|compilation réussie)(?![\p{L}\p{N}]))/iu;

const negatedCompletion =
  /(?<![\p{L}\p{N}])(?:not|n['’]t|never|pas|jamais|pas encore|non)\s+(?:yet\s+)?(?:done|complete|completed|finished|ready|passed|succeeded|terminé[es]?|fini[es]?|prêt[es]?)(?![\p{L}\p{N}])/iu;

export function isCompletionStatement(sentence: string): boolean {
  const unquoted = stripInlineQuotes(sentence).trim();
  if (unquoted.endsWith("?") || negatedCompletion.test(unquoted)) return false;
  return completionStatement.test(unquoted);
}

// Self-answered recap headings describe completed work rather than asking for input.
const rhetoricalRecap =
  /^(?:(?:what|how|where|when|who|which)\b[^?]*\b(?:did|have|had)\s+(?:i|we)\b|(?:what|how|where)\s+(?:i|we)\s+(?:changed|updated|fixed|built|added|removed|implemented|verified|tested|ran|checked|found|learned|shipped|did|made|created|refactored|modified|resolved|covered)\b)/iu;

// Require a choice or a request directed at the person operating Echo. In
// particular, interrogative words alone also start surveys and factual notes.
export function decisionQuestion(sentence: string) {
  if (!sentence.endsWith("?") || sentence.length > 520) return;
  if (isOptionalOffer(sentence) || isReportedCopy(sentence)) return;
  const unquoted = stripInlineQuotes(sentence).trim();
  if (!unquoted.endsWith("?")) return;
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
    rhetoricalRecap.test(ask) ||
    isOptionalOffer(ask)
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
  if (isOptionalOffer(sentence) || isReportedCopy(sentence)) return false;
  const probe = stripInlineQuotes(sentence).trim();
  if (!probe) return false;
  if (
    /\b(?:tu préfères|vous préférez|préféreriez-vous|would you (?:rather|prefer)|do you prefer)\b/iu.test(
      probe,
    ) &&
    /[?]|\b(?:or|ou)\b/iu.test(probe)
  )
    return true;
  if (
    /(?:\b(?:waiting (?:on|for)|depends on|awaits?|awaiting|pending|requires?)\s+(?:your|a user.s|the user.s|a human.s|the owner.s)\s+(?:final |explicit )?(?:choice|decision|approval|confirmation|preference|input|go-ahead|sign-off)\b|\b(?:attend(?:ons)?|dépend(?:ent)? de|en attente de|nécessite(?:nt)?|requier[et](?:nt)?|exige(?:nt)?)\s+(?:votre|ton|ta)\s+(?:décision|choix|préférence|accord|confirmation|validation|approbation)|(?:esperando|espera|necesit(?:o|amos)) (?:tu|su|vuestra) (?:decisión|elección|confirmación|preferencia|aprobación)|(?:wart\w* auf|benötig\w*) (?:deine|ihre|eure) (?:entscheidung|auswahl|bestätigung|freigabe)|^(?:¿(?:qué|cuál|debo|debemos|prefieres)|welche[rsn]? |soll(?:en)? (?:ich|wir) ).*\?$)/iu.test(
      probe,
    )
  )
    return true;

  return (
    /^(?:choose|decide|select(?!\s+(?:all|none)\b)|decision (?:needed|required)|please confirm|waiting for (?:your|a user.s) (?:final |explicit )?(?:choice|decision|approval|confirmation|preference|input|go-ahead|sign-off))\b/iu.test(
      probe,
    ) ||
    /\b(?:we|i) (?:still )?(?:need|require|await) (?:your|a) (?:final |explicit )?(?:decision|choice|confirmation|preference|approval)\b/iu.test(
      probe,
    ) ||
    /\b(?:can.?t|cannot) (?:finish|proceed|continue) (?:until|unless) (?:you|someone|the user) (?:choos|pick|prefer|decid)/iu.test(
      probe,
    ) ||
    /^(?:(?:il (?:nous )?)?(?:faut|reste à) (?:choisir|trancher|décider) entre|(?:nous avons|j['’]ai|on a) (?:encore )?besoin de (?:votre|ta|ton) (?:décision|choix|confirmation|accord)|(?:à vous de|à toi de|merci de) (?:choisir|préciser|confirmer))/iu.test(
      probe,
    )
  );
}
