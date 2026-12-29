/** Goes to the home composer. A closing palette hands its focus back first, hence the frame. */
export function openComposer(
  location: string,
  navigate: (path: string) => void,
) {
  if (location !== "/") navigate("/");
  requestAnimationFrame(() => document.getElementById("composer")?.focus());
}
