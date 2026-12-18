import * as Schema from "effect/Schema";
import { type Action, isTargetGuidance } from "./action.ts";
import { NonNegativeInt } from "./ids.ts";
import { InspectionDiagnostic } from "./inspectionDiagnostic.ts";

export const LaunchCheck = Schema.Struct({
  request: Schema.String,
  repository: Schema.optionalKey(Schema.String),
  machines: Schema.Array(Schema.String),
  projects: Schema.Array(Schema.String),
  candidateCount: Schema.Number,
  diagnostic: Schema.optionalKey(InspectionDiagnostic),
  checkedAt: Schema.String,
  durationMs: Schema.optionalKey(NonNegativeInt),
});
export type LaunchCheck = typeof LaunchCheck.Type;

/** Legacy, grouped and post-dispatch notices cannot safely resume a launch. */
export function launchCheckOperation(action: Action) {
  const prefix = `launch-guide:${action.spaceId}:${action.sourceRef}:check:`;
  if (!isTargetGuidance(action) || !action.dedupeKey.startsWith(prefix)) return null;
  return action.dedupeKey.slice(prefix.length).split(":")[0] || null;
}

const messages: Record<InspectionDiagnostic, readonly [string, string]> = {
  git_index_locked: [
    "The Git index is locked. Wait for the Git operation to finish, then check again.",
    "L’index Git est verrouillé. Attendez la fin de l’opération Git, puis vérifiez à nouveau.",
  ],
  vcs_timeout: [
    "Git status took too long. Wait for Git to finish, then check again.",
    "La lecture de l’état Git a dépassé le délai. Attendez la fin de l’opération Git, puis vérifiez à nouveau.",
  ],
  vcs_error: [
    "The machine could not read Git status. Check that the project folder opens in Git.",
    "La machine n’a pas pu lire l’état Git. Vérifiez que le dossier du projet s’ouvre dans Git.",
  ],
  timeout: [
    "The project inspection took too long. Check the machine’s availability and try again.",
    "La vérification du projet a dépassé le délai. Vérifiez la disponibilité de la machine, puis réessayez.",
  ],
  transport: [
    "The inspection connection failed. Check this machine under Environments.",
    "La connexion au service d’inspection a échoué. Vérifiez cette machine dans les environnements.",
  ],
  association_unknown: [
    "Git could not confirm the project’s primary repository. Check the linked folder and its Git remote.",
    "Git n’a pas pu confirmer le dépôt principal du projet. Vérifiez le dossier lié et son dépôt distant.",
  ],
  invalid_snapshot: [
    "The machine returned an incomplete Git status. Check its version and try again.",
    "La machine a renvoyé un état Git incomplet. Vérifiez sa version, puis réessayez.",
  ],
  project_missing: [
    "The project is no longer available. Review the linked projects.",
    "Le projet n’est plus disponible. Vérifiez les projets liés.",
  ],
  access_denied: [
    "The machine denied access. Review its permissions in Environments.",
    "La machine a refusé l’accès. Vérifiez ses autorisations dans les environnements.",
  ],
  unverified: [
    "Echo could not confirm the checkout. Check the linked project and its Git status.",
    "Echo n’a pas pu vérifier le dossier de travail. Vérifiez le projet lié et son état Git.",
  ],
};

export function inspectionRemedy(code: InspectionDiagnostic, french: boolean) {
  return messages[code][french ? 1 : 0];
}
