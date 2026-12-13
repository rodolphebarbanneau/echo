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
  ])("keeps ordinary work available for %s", (text) => {
    expect(isPrivateSetup(text)).toBe(false);
  });
});
