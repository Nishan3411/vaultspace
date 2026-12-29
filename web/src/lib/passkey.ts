/** WebAuthn glue: the browser converts between JSON and binary itself. */
function supported(): void {
  if (typeof PublicKeyCredential === "undefined" || !("parseCreationOptionsFromJSON" in PublicKeyCredential)) {
    throw new Error("This browser does not support passkeys here. Use an up-to-date browser over https or localhost.");
  }
}

function explain(e: unknown): Error {
  if (e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "AbortError")) return new Error("The passkey request was cancelled or timed out.");
  if (e instanceof DOMException && e.name === "InvalidStateError") return new Error("This device already has a passkey for your account.");
  return e instanceof Error ? e : new Error("The passkey did not work.");
}

export async function createPasskey(options: PublicKeyCredentialCreationOptionsJSON): Promise<unknown> {
  supported();
  try {
    const c = await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options) });
    return (c as PublicKeyCredential).toJSON();
  } catch (e) {
    throw explain(e);
  }
}

export async function getPasskey(options: PublicKeyCredentialRequestOptionsJSON): Promise<unknown> {
  supported();
  try {
    const c = await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options) });
    return (c as PublicKeyCredential).toJSON();
  } catch (e) {
    throw explain(e);
  }
}
