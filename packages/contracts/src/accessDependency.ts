// Public context and private setup must agree on which subject a requirement
// belongs to, even when the privacy check receives the entire reply.
export const contrastiveClause =
  /(?<![\p{L}\p{N}])(?:but|however|except|though|(?<!not |n['’]t )yet(?=\s+\p{L})|mais|cependant|toutefois|sauf|par contre|néanmoins|pourtant)(?![\p{L}\p{N}])/iu;

const accessHardBoundary =
  /[;|\r\n]|[.!?](?=\s|$)|:(?!\s*(?:missing|pending|required|needed|denied|unavailable|manquant|refusé|nécessaire|requis|en attente))|\s+[\u2013\u2014-]\s+/iu;
const accessSoftJoin = /(,\s*(?:(?:and|or|et|ou)\s+)?|\s+(?:and|or|et|ou)\s+)/iu;
const accessSubject =
  /(?<![\p{L}\p{N}])(?:access|credentials?|permissions?|sign[ -]?in|tokens?|connexion|accès|autorisations?|authorizations?)(?![\p{L}\p{N}])/iu;
// In combination these are setup credentials. Neither an ordinary key
// (e.g. a sort key) nor a certificate on its own implies private access.
const credentialPair =
  /(?<![\p{L}\p{N}])(?:(?:clés?|clefs?)\s+(?:et|ainsi que)\s+(?:(?:les?|un|des)\s+)?certificats?|certificats?\s+(?:et|ainsi que)\s+(?:(?:la|les|une|des)\s+)?(?:clés?|clefs?))(?![\p{L}\p{N}])/giu;
const accessFiniteVerb =
  /(?<![\p{L}\p{N}])(?:is|are|(?:isn|aren|hasn|haven|won)['’]t|was|were|be|been|being|i\s+am|has|have|had|do|does|did|can|could|will|would|shall|should|might|must|works?|worked|ran|passed|fails?|failed|exists?|existed|remains?|remained|needs?|requires?|awaits?|est|sont|sera|seront|était|étaient|être|été|suis|sommes|êtes|j['’]ai|tu\s+as|(?:il|elle|on|qui)\s+a|avons|avez|ont|avait|avaient|peut|peuvent|doit|doivent|faut|fonctionne(?:nt)?|marche(?:nt)?|passe(?:nt)?|échoue(?:nt)?|existe(?:nt)?|reste(?:nt)?|manque(?:nt)?|nécessite(?:nt)?|requier[et](?:nt)?|attend(?:ent)?|n['’](?:est|a|ont|ai|avons)|ne\s+(?:sont|peut|peuvent|doit|doivent|manque|manquent|fonctionne))(?![\p{L}\p{N}])/iu;
const availableStatus =
  /(?<![\p{L}\p{N}])(?:available|ready|confirmed|verified|checked|granted|active|enabled|configured|approved|present|working|fixed|resolved|cleared|ok|done|complete|completed|finished|disponibles?|pr[êe]te?s?|confirmée?s?|vérifiée?s?|accordée?s?|validée?s?|acti(?:f|ve)s?|obtenue?s?|corrigée?s?|résolue?s?|terminée?s?)(?![\p{L}\p{N}])/iu;
const leadingNegativeNoun = /^(?:no|neither|ni|aucune?|pas\s+de|pas\s+d['’])(?![\p{L}\p{N}])/iu;
const negativeDeterminer =
  /(?:^|[\s'’])(?:(?:no|neither|nor|ni|aucune?|pas de)\s+|pas d['’])(?:(?<change>new|additional|extra|further|other|nouvel(?:les?)?|nouveaux?|autres?)\s+)?(?:(?:[\p{L}\p{N}-]+\s+){0,2}(?:l['’])?|droits? d['’])$/iu;
const negatedRequirement =
  /\b(?:(?:not|no longer|isn['’]t|aren['’]t|won['’]t|pas|plus|non)\s+(?:be\s+)?(?:required|needed|necessary|missing|pending|requis(?:es?)?|nécessaires?|indispensables?|manquante?s?|en attente)|ne manque(?:nt)? (?:pas|plus))\b/iu;
const requirement =
  /(?<![\p{L}\p{N}])(?:required|needed|necessary|nécessaires?|indispensables?|requis(?:es?)?)(?![\p{L}\p{N}])/iu;
const accessObstacle =
  /(?<![\p{L}\p{N}])(?:missing|pending|denied|unavailable|(?:not|isn['’]t|aren['’]t|haven['’]t|hasn['’]t) (?:yet )?(?:been )?(?:available|granted)|must be granted|manqu(?:e|ent|ante?s?)|refusée?s?|indisponibles?|en attente|(?:pas|plus|non) (?:encore )?(?:été )?(?:disponibles?|accordée?s?|autorisée?s?)|(?:doit|doivent) être accordée?s?)(?![\p{L}\p{N}])/iu;
const unavailableAccess =
  /(?<![\p{L}\p{N}])(?:available|granted|disponibles?|accordée?s?)(?![\p{L}\p{N}])|^(?:to|for|in|on|aux?|à|pour|en|sur)(?![\p{L}\p{N}])/iu;
const requestBeforeSubject =
  /(?<![\p{L}\p{N}])(?:(?<negated>not|no longer|no|do(?:es)?n['’]t)\s+)?(?:requires?|needs?|missing|without|nécessite(?:nt)?|requiert|requièrent)\s+(?:[\p{L}\p{N}-]+\s+){0,4}(?:l['’])?$/iu;
const frenchNeed =
  /\bil (?:ne )?(?:(?:me|te|lui|nous|vous|leur) )?faut (?:(?<negated>pas|plus|aucune?) )?(?:(?:une?|des|du|de|le|la|les) |[dl]['’])?(?:(?:nouvel|nouveau|nouvelle) )?$/iu;

function isBareSubject(text: string): boolean {
  // "Verified registry access" is a noun phrase. "Registry access
  // verified" is a completed status, even without an explicit verb.
  const subject = accessSubject.exec(text);
  const tail = subject ? text.slice(subject.index + subject[0].length) : text;
  return (
    !accessFiniteVerb.test(text) &&
    !availableStatus.test(tail) &&
    !requirement.test(tail) &&
    !accessObstacle.test(tail)
  );
}

function sharesPredicate(last: string, joiner: string, previous: string): boolean {
  const predicate =
    accessFiniteVerb.exec(last) ?? requirement.exec(last) ?? accessObstacle.exec(last);
  if (!predicate) return false;
  // A comma can close an appositive ("access, including a certificate, is required").
  if (!predicate.index) return /^(?:including\b|as well as\b|ainsi qu['’e])/iu.test(previous);
  if (!isBareSubject(last.slice(0, predicate.index))) return false;
  if (/\b(?:or|ou)\b/iu.test(joiner)) return true;
  return (
    /\b(?:and|et)\b/iu.test(joiner) &&
    (!accessFiniteVerb.test(predicate[0]) ||
      /^(?:are|(?:aren|haven|won)['’]t|remain|will|must|have|sont|restent|manquent|seront|doivent|ont|n['’]ont|ne (?:sont|manquent))$/iu.test(
        predicate[0],
      ))
  );
}

function splitSoftAccessClauses(segment: string): string[] {
  // Buffer noun lists only until the first predicate. Never let a status
  // borrow a later requirement ("access enabled and two reviews required").
  const parts = segment.split(accessSoftJoin);
  const clauses: string[] = [];
  const subjects: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const text = parts[i]!.trim();
    if (!text) continue;
    if (
      subjects.length &&
      leadingNegativeNoun.test(subjects[0]!) &&
      !leadingNegativeNoun.test(text)
    ) {
      clauses.push(...subjects);
      subjects.length = 0;
    }
    if (isBareSubject(text)) {
      subjects.push(text);
      continue;
    }
    if (subjects.length && sharesPredicate(text, parts[i - 1]!, subjects.at(-1)!)) {
      clauses.push([...subjects, text].join(" "));
    } else {
      clauses.push(...subjects, text);
    }
    subjects.length = 0;
  }
  return clauses.concat(subjects);
}

function accessClauses(text: string, subject = accessSubject) {
  // Keep a key/certificate pair together before splitting on "et".
  const plain = text.replaceAll("**", "").replace(credentialPair, "accès");
  if (!subject.test(plain)) return [];
  return plain
    .replace(/[^\S\r\n]+/gu, " ")
    .split(contrastiveClause)
    .flatMap((part) => part.split(accessHardBoundary))
    .flatMap(splitSoftAccessClauses);
}

function clauseDependency(clause: string, subject: RegExpExecArray) {
  const before = clause.slice(0, subject.index);
  const after = clause.slice(subject.index + subject[0].length).trim();
  const negative = negativeDeterminer.exec(before);
  const request = requestBeforeSubject.exec(before) ?? frenchNeed.exec(before);
  if (negative && /^to (?:the |a )?(?:required|necessary) \p{L}/iu.test(after)) return "blocked";
  if (
    request?.groups?.negated ||
    negatedRequirement.test(after) ||
    (negative &&
      (requirement.test(after) ||
        /\b(?:missing|manquante?s?)\b/iu.test(after) ||
        (negative.groups?.change && !after)))
  )
    return "clear";
  // Lack of access can itself be the obstacle. "No access to the
  // registry" is materially different from "No access required".
  if (
    requirement.test(after) ||
    accessObstacle.test(after) ||
    (negative && unavailableAccess.test(after)) ||
    /\b(?:waiting (?:for|on)\b|en attente d['’e])/iu.test(before) ||
    request
  )
    return "blocked";
  if (availableStatus.test(after)) return "available";
}

export function accessDependency(text: string): "blocked" | "clear" | undefined {
  let clear = false;
  for (const clause of accessClauses(text)) {
    const subject = accessSubject.exec(clause);
    if (!subject) continue;
    const status = clauseDependency(clause, subject);
    if (status === "blocked") return "blocked";
    if (status === "clear" || status === "available") clear = true;
  }
  return clear ? "clear" : undefined;
}

export function isNegatedAccess(text: string): boolean {
  const clauses = accessClauses(text);
  if (!clauses.length) return false;
  // An available status cannot cancel a task or a blocker conditional on
  // access. Only discount a separate noun requirement after that status.
  const [first, second] = clauses;
  if (first && second && clauses.length === 2) {
    const subject = accessSubject.exec(first);
    const predicate =
      /\s+(?:are (?:required|needed|necessary)|sont (?:nécessaires|indispensables|requis(?:es)?))$/iu.exec(
        second,
      );
    if (
      subject &&
      clauseDependency(first, subject) === "available" &&
      predicate &&
      !accessSubject.test(second) &&
      isBareSubject(second.slice(0, predicate.index))
    )
      return true;
  }
  return clauses.every((clause) => {
    const subject = accessSubject.exec(clause);
    return subject
      ? clauseDependency(clause, subject) === "clear"
      : leadingNegativeNoun.test(clause);
  });
}

const privateSubject = /(?<![\p{L}\p{N}])(?:access|accès|sign[ -]?in|connexion)(?![\p{L}\p{N}])/iu;

export function hasPrivateAccess(text: string): boolean {
  if (/\b(?:log[ -]?in|se connecter)\b|autorisation requise pour le registre/iu.test(text))
    return true;
  return accessClauses(text, privateSubject).some((clause) => {
    const subject = privateSubject.exec(clause);
    if (!subject) return false;
    const status = clauseDependency(clause, subject);
    if (status === "blocked") return true;
    if (status === "clear") return false;
    // Keep requests for setup private even when phrased as instructions
    // rather than explicit blockers ("please grant repository access").
    return (
      /\b(?:sign[ -]?in|connexion)\b/iu.test(clause) ||
      /\b(?:missing|need(?:s|ed)?|require[sd]?|no|pending|without|grant|request)\b/iu.test(
        clause.slice(0, subject.index),
      )
    );
  });
}
