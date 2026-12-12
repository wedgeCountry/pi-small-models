import type { Profile } from "../core/router/profile.ts";
import { registerProfile } from "../core/router/router.ts";

export const PYTHON_PROFILE: Profile = {
  name: "python",
  extensions: [".py", ".pyi"],
};

export function registerPythonProfile(): void {
  registerProfile(PYTHON_PROFILE);
}
