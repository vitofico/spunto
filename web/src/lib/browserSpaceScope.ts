/** Browser preferences follow the account and space across credential rotation. */
export function browserSpaceScope(owner: string) {
  try {
    const identity: unknown = JSON.parse(owner);
    if (
      Array.isArray(identity) &&
      identity.length === 3 &&
      identity.every((value) => typeof value === "string")
    )
      return JSON.stringify(identity.slice(0, 2));
  } catch {
    /* Single-owner servers use an opaque owner ID. */
  }
  return owner;
}
