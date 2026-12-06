import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { PersistentCredentials } from "../host/credential-store.js";
import type { CredentialVault } from "../main/credentials.js";

export async function openTerminalCredentials(vault: CredentialVault) {
  if (!await vault.hasSavedCredentials()) return new InMemoryCredentialStore();
  // Use the TUI bundle's store class so Runtime can recognize its lazy vault.
  return new PersistentCredentials({}, async (provider, credential) => {
    if (credential?.type !== "oauth") throw new Error("Manage saved provider connections in the Pideck desktop app.");
    await vault.write(provider, credential);
  }, () => vault.snapshot());
}
