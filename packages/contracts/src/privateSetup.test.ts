import { describe, expect, it } from "vite-plus/test";
import { isPrivateSetup } from "./privateSetup.ts";

describe("private setup detection", () => {
  it.each([
    "What is your PIN?",
    "Options\nPIN\nPasswordless",
    "Your code is 1234",
    "OTP",
    "Which API key should I use?",
    "Share the api_key",
    "Send your MFA verification code.",
    "Enter the 6-digit code.",
    "Need a one-time password.",
    "Missing repository access",
    "Access denied",
    "Sign in on the worker.",
    "Client secret",
    "Mot de passe requis",
    "Accès requis",
    "Aucun accès disponible au registre.",
    "L’accès au registre est nécessaire pour continuer.",
    "Autorisation requise pour le registre de paquets.",
    "No new access is required, but credentials are missing.",
    "No new access needed. Sign-in required.",
    "No access required. Enter the code.",
    "Aucun nouvel accès requis, mais l’accès au registre est manquant.",
    "Quel est votre code de vérification ?",
  ])("recognizes %s", (text) => {
    expect(isPrivateSetup(text)).toBe(true);
  });

  it.each([
    "Authentication tests passed.",
    "Review the source code.",
    "Pin the item.",
    "Pin for later",
    "Should I pin this project?",
    "Which region should I use?",
    "Should we publish now that no new access is required?",
    "No new access needed, but the build is blocked.",
    "Sign-in is not required.",
    "Aucun nouvel accès n’est nécessaire.",
    "Aucun nouvel accès, aucun changement, aucune suite nécessaire.",
    "Accès disponible, aucune intervention nécessaire.",
  ])("keeps ordinary work available for %s", (text) => {
    expect(isPrivateSetup(text)).toBe(false);
  });
});
