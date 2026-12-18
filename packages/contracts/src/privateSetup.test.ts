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
    "Registry access isn't required, but sign-in is pending.",
    "Registry access and a certificate are not required. Please grant production access.",
    "Neither access nor a certificate is needed.\nOptions\nPIN",
    "No new access needed. Registry access, a certificate, and approval are required.",
    "Registry access and a certificate are not required. Enter the password.",
    "Sign-in is not required, but registry access isn't available.",
    "L’accès au registre est disponible, mais l’accès au dépôt est en attente.",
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
    "We don't need registry access.",
    "Neither registry access nor a certificate is required.",
    "Ni l’accès au registre ni un certificat ne sont nécessaires.",
    "Registry access is available. A review is required.",
    "Registry access and a certificate aren't required.",
    "Registry access and a certificate will not be required.",
    "L’accès au registre et un certificat ne seront pas nécessaires.",
    "Aucun nouvel accès n’est nécessaire.",
    "Aucun nouvel accès, aucun changement, aucune suite nécessaire.",
    "Accès disponible, aucune intervention nécessaire.",
  ])("keeps ordinary work available for %s", (text) => {
    expect(isPrivateSetup(text)).toBe(false);
  });
});
